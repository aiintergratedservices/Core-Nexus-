package com.corenexus.mobile.data

import io.github.jan.supabase.SupabaseClient
import io.github.jan.supabase.postgrest.query.filter.FilterOperator
import io.github.jan.supabase.realtime.PostgresAction
import io.github.jan.supabase.realtime.channel
import io.github.jan.supabase.realtime.postgresChangeFlow
import io.github.jan.supabase.realtime.realtime
import java.util.UUID
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.flow.onCompletion
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.withTimeout

/**
 * A project-filtered realtime subscription. Postgres RLS still decides which
 * rows the signed-in user is allowed to receive.
 */
class HostedRoomRealtime(private val client: SupabaseClient) {
    fun observeMessages(projectId: String, onConnected: () -> Unit = {}): Flow<Unit> {
        val normalizedId = runCatching { UUID.fromString(projectId).toString() }
            .getOrElse { throw IllegalArgumentException("A valid project ID is required.") }
        require(normalizedId == projectId.lowercase()) { "A valid project ID is required." }

        val channel = client.channel("room:$normalizedId:messages")
        val changes = channel.postgresChangeFlow<PostgresAction.Insert>(schema = "public") {
            table = "messages"
            filter("project_id", FilterOperator.EQ, normalizedId)
        }
        val taskInserts = channel.postgresChangeFlow<PostgresAction.Insert>(schema = "public") {
            table = "agent_tasks"
            filter("project_id", FilterOperator.EQ, normalizedId)
        }
        val taskUpdates = channel.postgresChangeFlow<PostgresAction.Update>(schema = "public") {
            table = "agent_tasks"
            filter("project_id", FilterOperator.EQ, normalizedId)
        }

        return merge(changes.map { Unit }, taskInserts.map { Unit }, taskUpdates.map { Unit })
            .onStart {
                withTimeout(10_000) { channel.subscribe(blockUntilSubscribed = true) }
                onConnected()
            }
            .onCompletion {
                runCatching { client.realtime.removeChannel(channel) }
            }
    }
}

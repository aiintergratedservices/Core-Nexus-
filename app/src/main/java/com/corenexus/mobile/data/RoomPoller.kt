package com.corenexus.mobile.data

import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

/**
 * Polling replacement for HostedRoomRealtime. DRAFT.
 *
 * Supabase Realtime goes away with Supabase, and no free tier offers an
 * equivalent push channel at this scale (Supabase Free capped Realtime at
 * 200 concurrent connections; the design model needs thousands). The room
 * screen therefore polls the API with a cursor, exactly like the durable
 * relay's cursor-based catch-up.
 *
 * API additions this relies on (replacement api.ts):
 *   GET /projects/{id}/messages?after=<message-id>&limit=100
 *   GET /projects/{id}/agent-tasks?after=<task-id>&limit=100
 * Both return rows created after the cursor, oldest first. The fetcher
 * returns true when it saw new rows (so the screen refreshes), false
 * otherwise. The poller itself never parses room data.
 *
 * Polling budget (see AUTH-REPLACEMENT.md): 30 seconds while the room
 * screen is open, 60 seconds when the app is backgrounded. A 30-second
 * interval with 50k monthly active users averaging 10 open-room minutes
 * a month is ~1M polls a month — inside Vercel Hobby's 1M invocations
 * only if nothing else calls the API, so the interval is a tuning knob,
 * not a promise. Fetch-on-activity (pull to refresh, after posting) does
 * most of the work; polling is only the catch-up net.
 */
data class RoomCursor(
    val lastMessageId: String? = null,
    val lastTaskId: String? = null,
)

class RoomPoller(
    /** Returns true when the fetch found new rows. */
    private val fetchNew: suspend (projectId: String, cursor: RoomCursor) -> RoomCursor?,
    private val intervalMs: Long = 30_000L,
) {
    /**
     * Emits Unit whenever new room data arrived (message or task change).
     * Same Flow<Unit> shape as HostedRoomRealtime.observeMessages, so the
     * screen change is a one-line swap.
     */
    fun observe(projectId: String): Flow<Unit> = flow {
        var cursor = RoomCursor()
        while (true) {
            val next = runCatching { fetchNew(projectId, cursor) }.getOrNull()
            if (next != null && next != cursor) {
                cursor = next
                emit(Unit)
            }
            delay(intervalMs)
        }
    }
}

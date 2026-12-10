package com.corenexus.mobile.data

import com.corenexus.mobile.model.ConvergenceEvent
import com.corenexus.mobile.model.ConvergencePhase

/**
 * In-memory Convergence activity log for the current session.
 * Only records events emitted by real orchestration phases.
 */
class ConvergenceLog(private val maxEvents: Int = 50) {
    private val events = ArrayDeque<ConvergenceEvent>()

    @Synchronized
    fun append(event: ConvergenceEvent): List<ConvergenceEvent> {
        events.addLast(event)
        while (events.size > maxEvents) events.removeFirst()
        return snapshot()
    }

    @Synchronized
    fun snapshot(): List<ConvergenceEvent> = events.toList()

    @Synchronized
    fun clear() {
        events.clear()
    }

    @Synchronized
    fun currentPhase(): ConvergencePhase =
        events.lastOrNull()?.phase ?: ConvergencePhase.IDLE
}

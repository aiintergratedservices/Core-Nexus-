package com.corenexus.mobile.model

/**
 * A business-readable summary. It is not a decision. The owner records the decision separately.
 */
object DecisionBrief {
    fun format(question: String, replies: List<AgentReply>, unresolvedDisagreement: Boolean): String {
        val ok = replies.filter { it.status == "ok" }
        val options = if (ok.isEmpty()) {
            "- No successful options."
        } else {
            ok.joinToString("\n") { "- ${it.agentName}: ${it.text.take(160)}" }
        }
        val disagreement = if (unresolvedDisagreement) {
            "Unresolved. Do not treat the synthesis as a vote."
        } else {
            "No stance split detected. Still confirm before acting."
        }
        return """
            Decision brief
            Question: ${question.take(300)}
            Options:
            $options
            Disagreement: $disagreement
            Owner action: Accept, Revise, or Reject. Agents do not decide.
        """.trimIndent().trimStart()
    }
}

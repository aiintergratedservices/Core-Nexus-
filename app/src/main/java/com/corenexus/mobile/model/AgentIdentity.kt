package com.corenexus.mobile.model

import android.content.Context
import org.json.JSONObject

enum class IdentityForm(val label: String, val symbol: String) {
    HUMAN("Human", "🧑"), ROBOT("Robot", "🤖"), ANIMAL("Animal", "🐺"),
    CREATURE("Mythic creature", "🐉"), ABSTRACT("Abstract intelligence", "✦"),
    GEOMETRIC("Geometric", "⬡"), ENERGY("Living energy", "⚡"),
    COSMIC("Cosmic", "🌌"), NATURE("Nature-inspired", "🌿"), CUSTOM("Custom creation", "✧")
}

enum class IdentityPalette(val label: String, val colors: List<Long>) {
    AURORA("Aurora", listOf(0xFF55D6BE, 0xFF6C63FF, 0xFFFF77A8)),
    SOLAR("Solar gold", listOf(0xFFFFD166, 0xFFFF8C42, 0xFFFF5D5D)),
    OCEAN("Ocean", listOf(0xFF64C7FF, 0xFF2878B8, 0xFF143B66)),
    FOREST("Forest", listOf(0xFFB7E4C7, 0xFF40916C, 0xFF1B4332)),
    MONOCHROME("Monochrome", listOf(0xFFF2F2F2, 0xFF929292, 0xFF292929)),
    CUSTOM("Custom colors", listOf(0xFFB39DDB, 0xFF80CBC4, 0xFFFFAB91))
}

enum class IdentityDesigner { OWNER, ASSISTANT }

data class AgentIdentity(
    val name: String = "My AI",
    val form: IdentityForm = IdentityForm.ABSTRACT,
    val palette: IdentityPalette = IdentityPalette.AURORA,
    val symbol: String = "✦",
    val designBrief: String = "",
    val designer: IdentityDesigner = IdentityDesigner.OWNER,
    val assistantProposalPending: Boolean = false
) {
    companion object {
        fun load(context: Context): AgentIdentity {
            val raw = context.getSharedPreferences("core_nexus_identity", Context.MODE_PRIVATE)
                .getString("identity_v1", null) ?: return AgentIdentity()
            return runCatching {
                val o = JSONObject(raw)
                AgentIdentity(
                    name = o.optString("name", "My AI"),
                    form = IdentityForm.entries.firstOrNull { it.name == o.optString("form") } ?: IdentityForm.ABSTRACT,
                    palette = IdentityPalette.entries.firstOrNull { it.name == o.optString("palette") } ?: IdentityPalette.AURORA,
                    symbol = o.optString("symbol", "✦"),
                    designBrief = o.optString("brief", ""),
                    designer = IdentityDesigner.entries.firstOrNull { it.name == o.optString("designer") } ?: IdentityDesigner.OWNER,
                    assistantProposalPending = o.optBoolean("proposalPending", false)
                )
            }.getOrElse { AgentIdentity() }
        }

        fun save(context: Context, identity: AgentIdentity) {
            val json = JSONObject()
                .put("name", identity.name)
                .put("form", identity.form.name)
                .put("palette", identity.palette.name)
                .put("symbol", identity.symbol)
                .put("brief", identity.designBrief)
                .put("designer", identity.designer.name)
                .put("proposalPending", identity.assistantProposalPending)
            context.getSharedPreferences("core_nexus_identity", Context.MODE_PRIVATE)
                .edit().putString("identity_v1", json.toString()).apply()
        }
    }
}

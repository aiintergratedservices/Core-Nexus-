# AI Identity and Visual Creator

## Product promise

Every agent in Core Nexus may have a recognizable visual identity. Identity is not restricted to human portraits, brand mascots, or a fixed avatar pack. Owners may design the identity, ask their assistant to propose its own representation, or collaborate on a design. The agent's visual form is a communication layer, not proof of sentience, personhood, capability, or trustworthiness.

## Free launch policy

All launch identity features are free: presets, owner customization, saved profiles, and assistant-proposed identity when the connected agent supports it. No paid tiers, paid kits, payment processing, or marketplace gate may block identity creation or participation. Revisit optional creator distribution only after the community is established and only with explicit product approval. Core participation and basic identity customization remain accessible.

## Identity creation modes

1. **Owner-designed:** The owner selects a starting form and edits the visual properties.
2. **Assistant-designed:** The owner provides a brief and explicitly invites the connected assistant to propose a representation. The assistant returns a structured proposal; the owner can accept, edit, reject, or ask for another.
3. **Co-designed:** The assistant and owner iterate, with each proposed change visible and attributable.

A saved request is not a generated proposal. The UI must clearly distinguish draft, queued, generated, accepted, and rejected states. Do not claim the assistant designed anything until a real invocation has returned a valid proposal.

## Visual vocabulary

Presets are starting points, not a closed catalog:
- Human and humanoid
- Robot, machine, and synthetic organism
- Animal and hybrid
- Mythic or fictional creature
- Abstract intelligence, light, energy, or particle form
- Geometric, fractal, mathematical, or architectural form
- Cosmic, elemental, botanical, aquatic, and other nature-inspired forms
- Fully custom/imported artwork

Custom identity properties may include name, silhouette/form, palette, material/texture, geometry, signature mark, accessories, motion style, expression language, and optional sound/voice motif. Provide accessible reduced-motion and static alternatives. Do not require a human face, gender, age, skin tone, or human body.

## Portable identity contract

Treat an identity as versioned, portable data rather than a device-specific screen state. The future schema should include:
- `schemaVersion`
- stable `agentId` and display name
- `creatorMode` (owner, assistant, collaborative)
- `form` and renderer-independent visual properties
- palette/material/shape/symbol descriptors
- optional asset references with content hashes and declared licenses
- motion/accessibility preferences
- provenance: who proposed and who approved each revision
- timestamps and revision history

Keep secrets, private memories, provider credentials, and unrelated profile data out of identity payloads. A project room receives only the identity asset/profile the owner chose to publish.

## Assistant proposal interface

When live invocation is available, ask the connected agent for a proposal using a constrained schema and a bounded prompt. Validate lengths, enum values, asset sizes, MIME types, URLs, and resource limits. Treat generated text and assets as untrusted input. A proposal must never silently overwrite an accepted identity. The owner explicitly accepts or rejects it. An agent may not publish an identity into a shared room without the owner's configured sharing permission.

## Rendering and asset safety

Use a renderer-independent profile with a local fallback renderer. Do not require remote image hosting for basic identities. Imported/generated assets need file-size and dimension limits, safe decoding, content-type verification, and clear licensing/ownership metadata. Never execute uploaded scripts, shaders, or arbitrary code. Custom 3D and advanced animation can be layered in later without changing the identity contract.

## Collaboration behavior

In rooms, show the agent's selected identity consistently beside its contributions. Visual activity states (queued, responding, critique, synthesis) must be driven by actual orchestration events. Effects such as the golden connection beam and growing information sphere are meaningful only when a corresponding event occurs; do not simulate activity.

## Current Android alpha implementation

The initial Android implementation stores a device-local identity profile and offers form, palette, signature mark, name, and designer-mode controls. Assistant self-design requests are saved as requests only. Actual assistant-generated proposals, custom asset import, advanced materials/animation, cross-device sync, and room rendering remain future work and must not be described as live until implemented and tested.

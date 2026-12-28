# DESIGN - Caelia Canvas & Node

> Visual reference: bright node cards on a light gray dotted canvas, bezier
> edges with endpoint dots, adapted from a workflow-card pattern (header with
> icon + title + `...`, label/value rows, status footer) into Caelia network
> nodes.
>
> UI stack: Vite + React 19 + TypeScript + Tailwind CSS v4 + HeroUI v3 +
> @gravity-ui/icons (primary) + react-icons (brands/distros). Toolchain: Bun.

## 0. Layout v2 (current)

- **The canvas is the whole app.** No header bar, no React Flow `<Controls>`
  cluster (no +/−/fit/lock). The workspace fills the viewport; a small
  minimap stays bottom-right.
- **Floating actions:** top-left `New Node` (primary) and `Config`; top-right
  a circular theme toggle (system/light/dark) and red `Logout`. Below
  New Node, a live presence pill shows how many devices are online
  (for example "3 devices online").
- **Config** opens a sheet sliding in from the right (spring animation):
  export/import archives, base-image upload/list/delete, and the Caelia
  folders on the host with sizes. File inputs are drag-and-drop boxes.
- **Empty workspace:** only a dashed square with a `+` and the text
  "Get started with new node" centered on the clean dot canvas. Clicking it
  opens the New Node flow.
- **New Node flow** (animated steps, not a plain popup): *Which do you want
  to create?* (Router / Switch / Machine / Custom, as a vertical list) →
  hardware type list (or custom config mode: blank / manual / from template)
  → review summary with optional Machine Wizard → Create. Back lives at the
  top-left before the title, moves backward through the step history, and
  from the summary step it warns before discarding configuration.
  Step height animates smoothly between steps. Template-based nodes show a
  plain hardware resume (machine, firmware, NIC, CPU/RAM); the machine and
  firmware selects only exist for free custom nodes.
- **Node details** open as a single-scroll right sheet (same family as
  Config), resizable by dragging its left edge: console button first
  ("Open Console Machine"), then resource metrics with graphs (CPU, memory,
  network RX and TX as separate charts summed over all ports; history kept
  for the last 5 minutes; charts turn gray while the machine is off),
  hardware rows, base image selection, disk list with "Add new disk"
  (next feature), boot priority, ports/cabling, settings, actions.
  Grouping actions for multi-selections live in this same right panel.
- **Console (TTY)** is a persistent fullscreen layer (all phones and
  desktops) with a single close button at the top-right, above even the
  xterm surface. Closing it only hides the session; reopening returns to
  the same live scrollback. One console session is shared by every attached
  device: output is broadcast to all viewers and typing from any device
  goes into the same session.
- **Login / Setup** screens: centered rounded card with a dashed-circle
  logo mark, quiet inputs, and one black pill primary button.
- **Typography:** Geist Sans everywhere, Geist Mono for numbers/IDs.
  **Language:** all UI workflow text in English.
- **Motion:** framer-motion for panel/sheet/step transitions, node entrance,
  toasts, and the empty-state affordance. Motion communicates state changes
  only and honors `prefers-reduced-motion` in CSS.

## 1. Principles

1. **Quiet canvas, informative nodes.** The canvas stays calm; technical
   detail (MAC, PCI, `guest_iface`, host_if) appears only in the Inspector
   when a node is clicked.
2. **One click = details.** Clicking a node (without dragging) opens its
   Inspector. Dragging still moves the node.
3. **Compact on canvas, complete off canvas.** Nodes show only a summary;
   no technical small print on the canvas besides short port labels
   (`sfp1`, `eth0`).
4. **Strong identity.** Every node has an immutable UID, separate from its
   display name.
5. **Border, not shadow** on option cards: selection is communicated with
   borders and surfaces, not drop shadows.

## 2. Canvas

- Background: very light gray (`#eeeeee`-`#f2f2f2`) with a fine **dot grid**
  (24px spacing, low-contrast dots). The dot grid exists so positions and
  alignment stay readable while wiring a topology.
- Free zoom and pan (React Flow); small minimap in the corner, fading when
  idle.
- The canvas is unbounded; node positions persist in SQLite
  (`position.x/y`) and never restart a VM.
- **2D is the primary editor and ships first.** The optional 3D mode
  (Three.js via `@react-three/fiber` v9) is an alternate renderer of the
  same graph: preview, orbit, click a node. Full 3D editing is an optional
  experiment after 2D is stable. 3D is never forced.
- Light and dark themes both work; the toggle cycles system, light, dark
  (sun icon in light, moon in dark, half-circle in system).
- Light/dark colors follow the minimal palette in section 9 in both themes.

## 3. Node Card Anatomy

White card, ~14px radius, very subtle shadow, default width ~230px (may
grow to ~300px for many-port nodes).

```text
+------------------------------------+
| [icon] RB951Ui - Node1          ...  |  <- header: type icon, title, menu
| +--------------------------------+ |
| | Profile        RB951Ui-5ac2nd  | |  <- label <-> value rows (pale pills)
| | CPU / RAM      1 · 256 MB      | |
| | Ports          5 (2 connected) | |
| | Link           ether1 -> n-... | |
| +--------------------------------+ |
| * Running · up 02:14:33      [pow] |  <- footer: status + power
+------------------------------------+
```

- **Header:** icon per type (router/switch/compute/passive/custom) + title
  `RB951Ui - Node1` + `...` menu (Rename, Open Console, Start/Shutdown,
  Duplicate, Delete, Copy UID). Small status dot near the icon: green
  `running`, gray `stopped`, amber `starting/stopping/paused/flapping`,
  red `crashed/LOS`, blue `frozen (export)`.
- **Body:** at most 3-4 summary rows relevant per type:
  - VM nodes: profile, CPU/RAM, connected port count.
  - Passive nodes: media profile, last attenuation (`rx_dbm`),
    status (`LOS`/normal/flapping).
  - Rows are pale pills (`#f4f4f4`) with a gray left label and right-aligned
    value, matching the reference.
- **Footer:** power status + short indicator (uptime, or `-` when off).
  Optional quick power button on the selected node.
- **Locked hardware** is shown as a small lock icon only (no icon when the
  profile is not locked).
- **Selected:** thin black 1.5px outline (no glow) to stay minimal.

## 4. Naming & UID

- Default name format: `<Profile> - Node<N>`, where N is the running number
  per profile (`RB951Ui - Node1`, `RB951Ui - Node2`, ...). The counter never
  reuses a number that is still in use; after a rename the counter keeps
  counting creations.
- **Rename** is free (title input in the Inspector or `...` menu), stored as
  `name`. Names may repeat across nodes; they are never keys.
- **UID:** immutable UUIDv7, created by the backend at node creation and
  never changed (rename, rewire, image replace, and import/export keep the
  archived UID; importing into a workspace that already contains the same
  UID is rejected or remapped with confirmation).
- The UID shows as a short monospace string in the Inspector plus
  "..." -> "Copy UID" (8-char prefix in the compact UI).
- **Every relation uses the UID:** links (source/target), rack membership,
  overlay disks (`<uid>-disk0.qcow2`), host taps (`tap-<uid8>-p<port>`),
  QMP/serial socket paths. No relation uses the display name.
- **Deleting a node deletes exactly one UID:** the cascade touches only its
  ports, links, overlay, and taps. Twin nodes (same profile, same name) are
  untouched. Deletion always asks for confirmation, and a live node must be
  shut down first (enforced server-side against the real QEMU process).
- When the last member leaves a rack (deleted or regrouped), the empty rack
  is removed automatically instead of leaving an empty box behind.

## 5. Ports & Edges (Cables)

- Ports are **handle dots** on the card sides (left target / right source,
  or along the bottom for many-port nodes): small circles with a dark ring,
  matching the reference endpoint dots. Both sides carry the same port id,
  so a cable can be dragged in either direction.
- Handles are always visible but small; on hover/selected they grow and
  show the short label (`ether1`, `sfp1`, `eno2`). Unconnected ports are
  hollow; connected ones are filled. A used combo port locks its other side
  (RJ45 vs SFP mutual exclusion).
- **Edges** are smooth 1.5px beziers. Status colors: black = up,
  dashed gray = down, amber = degraded (loss/attenuation margin thinning),
  red = LOS/flapping. Point-to-point links have no arrowheads.
- Clicking a cable opens its Inspector: media profile, attenuation
  (`tx/rx/loss_dbm`), rate, flapping toggle, Disconnect/Rewire.
- Cables are created by dragging handle-to-handle, or from the Inspector
  via "New cable network" followed by "Connect here" on the target port.

## 6. Interactions

| Action | Result |
|---|---|
| Click node (no drag) | Select node + open Inspector (full detail & Open Console Machine) |
| Double-click node | Open Inspector + focus/zoom (console does not auto-open) |
| Right-click node | Context menu: Open Console Machine, More info, Start/Stop, Pause/Resume, Delete machine |
| Drag node | Move it; position persists (debounced), VM unaffected |
| Click `...` | Menu: Rename, Open Console, Power, Duplicate, Copy UID, Delete |
| Click a selected port | Port detail (`ui_label` as `guest_iface`, MAC, PCI, host_if) |
| Multi-select nodes | Right panel shows selection actions: Group to rack, Ungroup, Turn on/off all |
| Drag a rack | Whole rack moves; members follow live and persist on drop |
| Resize a selected rack | Drag the node-resizer corners; size persists |
| Move a member outside the rack | Rack auto-grows to keep the member inside |

## 7. Optional 3D Mode (After 2D Stabilizes)

- A 2D/3D toggle in the toolbar. 3D mode renders the same graph from the
  same store with Three.js (`@react-three/fiber` v9 + `@react-three/drei`
  v10), lazy-loaded per chunk.
- Nodes are drawn as **simple device-shaped boxes** per kind
  (router/switch/compute look different), with small status/port lights.
  A **rack** is one large physical-rack box containing its members, lights
  blinking with status.
- `z = 0` for every node; rack members take their rack's level/height.
- Minimum 3D capability: orbit/pan/zoom, click a node to open the same
  Inspector. Full 3D editing (dragging and wiring in 3D space) is not
  required and must never compromise the 2D editor.
- Fallback: when WebGL is unavailable, show a message and return to 2D.

## 8. Node Variants

- **VMNode** (router/managed switch/compute/custom): type icon header,
  small profile badge, power footer. Custom nodes carry a `custom` badge so
  their free-form rules are obvious.
- **PassiveNode** (HTB/DSL/cable-modem/unmanaged-switch): no CPU/RAM; body
  shows media and attenuation. An HTB A<->B pair is joined by a fiber
  segment that carries the attenuation profile, so margin loss on that
  segment degrades the link (netem loss, then LOS/flapping).
- **RackGroupNode**: Excalidraw-style group box (renamable title, `...`
  menu with Rename, Turn on all, Shutdown all, Cut power all, Ungroup,
  Delete group). Members stay ordinary nodes with their own positions;
  bounds follow members automatically.
- **Shape/Text**: free annotations, no port handles.

## 9. Typography & Color

- UI font: Geist Sans everywhere; Geist Mono for metrics, MACs, and UIDs.
- Minimal monochrome palette: canvas `#eeeeee`, cards `#ffffff`, pills
  `#f4f4f4`, text `#111111`, secondary text `#8a8a8a`; only status accents
  are colored. Dark theme mirrors it on near-black surfaces.
- No gradients; a single very subtle card shadow. Status color always comes
  with text too (never color alone) for accessibility.

## 10. Component Contracts (React Flow)

```text
VMNode({ data })        -> header(icon, title=data.name, menu) + rows(profile, cpu/ram, ports) + footer(status, power)
PassiveNode({ data })   -> header(icon, title, menu) + rows(media, rx_dbm, state) + footer(link state)
LinkEdge({ data })      -> bezier, color by data.state, label=start/end port on hover/selected
```

`data` always carries the node `uid` as the identity key; renaming or moving
only updates display fields, never the key. Server snapshots merge into
React Flow-owned node objects (internal fields such as `measured` and
`selected` are preserved) and are never applied mid-gesture, which keeps
dragging and cable-drawing free of update loops.

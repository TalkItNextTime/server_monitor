# server-monitor operator UI

React 19 + Vite + TypeScript dashboard embedded into the server binary.

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Vite dev server on :5173 (proxies `/api` to :8080) |
| `npm test` | Vitest + Testing Library |
| `npm run typecheck` | `tsc -b` |
| `npm run build` | Production build + copy to `../internal/webui/dist` |

## Design

Signal-room / oscilloscope-paper operator console. Light default with selected dark theme.
Chart series colors validated with the dataviz palette validator (RX/TX/CPU/memory categorical slots).

See repo [docs/operations.md](../docs/operations.md) for embed + deploy notes.

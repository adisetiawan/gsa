# GSA — Gymnastics Club Management

- What to build: [SPEC.md](SPEC.md)
- Why it is built this way: [docs/adr/](docs/adr/README.md)
- Terms: [docs/GLOSSARY.md](docs/GLOSSARY.md)
- Tasks: [tasks/todo.md](tasks/todo.md)
- Running it in production: [docs/runbook.md](docs/runbook.md)

## Commands

```bash
bun install
bun run lint        # biome check
bun run format      # biome check --write (format, sort imports)
bun run typecheck   # vue-tsc -b
bun run test        # all workspaces
bun run dev         # api on :3000 + web on :5173
bun run build       # web → apps/api/public
```

Full stack locally (Docker): `cd deploy && docker compose --env-file trial.env -f compose.yml -f compose.trial.yml up -d --build`, then https://localhost:8443.

# server/AGENTS.md — backend source of truth

Use this file for all changes under `server/`. The root `AGENTS.md` is only a router; this file owns
backend architecture and coding rules.

## Runtime and commands

Node version: `20.12` from `.node-version`. Build target is Node 18 through `tsup`.

Run commands from `server/`:

```bash
npm run start:dev          # validate schema + lint + watch build + nodemon
npm run validate:schema    # validate ../openapi/schema.json
npm run lint               # ESLint 9 flat config
npm run build              # clean + tsc --noEmit + tsup
npm run test:pipeline      # concise Jest result; requires PostgreSQL + Redis
npm run test:pipeline -- path/to/test.ts -t "test name" --runInBand
```

Before running or debugging backend tests, read `.agents/skills/backend-test-runner/SKILL.md`.
Normal verification must use `test:pipeline`. Detailed output is allowed only for one isolated test,
and every direct/manual Jest command outside `npm run` must include `--forceExit`.

Test dependencies: PostgreSQL and Redis. Create `server/.env.pg` from
`server/docs/env_examples/env.pg.example.md` with credentials matching the test defaults, then start
only the required local services from `server/`:

```bash
docker compose up -d postgres oq-redis
```

## Architecture layers

```text
bootstrap/  -> composition root; may import all layers
presentation -> application -> domain
application -> infrastructure only where current pragmatic code already does so
shared/     -> dependency-neutral config, DI tokens, logging contracts, context types
```

Layer responsibilities:

- `domain/` — pure logic, entities, enums, DTOs, mappers, validators, errors, state machine. No I/O
  and no imports from application/infrastructure/presentation.
- `application/` — use cases, orchestration services, action executors, workers, jobs, ports,
  factories. No presentation imports and no Socket.IO/Express transport APIs.
- `infrastructure/` — TypeORM/PostgreSQL, Redis, S3/MinIO, pino implementation, migrations,
  storage/database adapters.
- `presentation/` — Express REST controllers, Socket.IO setup/dispatching, realtime adapter,
  middleware, Joi schemes. Do not import infrastructure directly.
- `shared/` — DI tokens, config, logger contracts, request/socket context types. Must remain
  dependency-neutral.
- `bootstrap/` — composition root; registers runtime objects, concrete adapters, repositories,
  action handlers, cron jobs, and translation setup.

Path aliases are configured in `tsconfig.json` and Jest:

- `domain/*`
- `application/*`
- `infrastructure/*`
- `presentation/*`
- `shared/*`
- `bootstrap/*`
- `tests/*`

Use aliases, not deep relative paths.

## Dependency injection

Current DI source of truth:

- Tokens: `src/shared/di/tokens.ts`
- Bootstrap: `src/bootstrap/bootstrapContainer.ts`
- Runtime entry: `src/ServeApi.ts`
- Action handler registration: `src/application/config/ActionHandlerConfig.ts`

Use `@singleton()` for concrete services/adapters that are resolved by the tsyringe container. Use
`@inject(DI_TOKENS.X)` for interfaces/ports and external runtime objects. Action handlers are
currently registered manually in `ActionHandlerConfig.ts`; follow that pattern unless the task
explicitly asks for a handler-registration refactor. Do not create a second container or revive
legacy `application/Container.ts` patterns.

## Socket/game action architecture

Current game-changing socket flow:

```text
SocketIOInitializer
  -> SocketActionDispatcher
  -> SocketActionMap
  -> GameActionExecutor
  -> GameActionHandler/use case
  -> DataMutationProcessor
  -> RealtimeGateway / Redis / timer / stats side effects
```

Rules:

- `SocketActionMap.ts` is the single source of truth for public socket event → `GameActionType`
  mappings.
- Presentation validates/normalizes payloads and builds `GameAction` objects; it does not mutate
  game state.
- Game-changing actions use `GameActionExecutor.submitAction(...)` and are serialized per game
  through the Redis queue/lock.
- Only non-mutating actions, such as chat-style reads/broadcasts, may use `submitDirectAction(...)`
  and `directExecution: true`.
- Use cases return `ActionHandlerResult` with `DataMutation[]`; they do not directly write Redis or
  emit Socket.IO.
- Application realtime output goes through `application/ports/realtime/RealtimeGateway` or broadcast
  mutations, not direct Socket.IO imports.
- Transport-specific socket context changes belong in presentation hooks only when the side effect
  is truly transport-level.

Before adding/changing a socket action, read:

- `.agents/skills/backend-socket-action/SKILL.md`
- `server/docs/how-to-add-socket-action.md`
- `server/docs/game-action-executor.md`
- `docs/specs/game-state-matrix.md` if gameplay state changes

## REST architecture

REST controllers are class-based and use Express `Router`.

Rules:

- Register routes in presentation controllers.
- Wrap async handlers with `asyncHandler`.
- Validate request data with `RequestDataValidator` and Joi schemes from `presentation/schemes/`.
- Delegate business logic to application services/use cases.
- Return `HttpStatus` enum values where possible.
- Do not put TypeORM entities, Socket.IO objects, or infrastructure clients on `req`; use `req.auth`
  for request identity.

## Domain and state-machine rules

The game is stateful and realtime. Small-looking changes can break fairness.

When touching game state:

- Inspect `domain/entities/game/Game.ts` and relevant domain logic/validators.
- Preserve score clamps, No Risk behavior, eligibility rules, skipped/answered player semantics,
  timers, and final-round phase rules.
- Update `docs/specs/game-state-matrix.md` or a feature-specific spec when a phase, role, CTA,
  timer, or disabled reason changes.
- Add tests for race-sensitive behavior and invalid payloads.

## Error handling

Error hierarchy:

- `BaseError`
- `ClientError` — expected/user-facing, translated where needed, normally not logged as server
  failures.
- `ServerError` — internal/server-side, logged.
- `ErrorController.resolveError(...)` centralizes resolution.
- Register server translations in `SUPPORTED_LANGUAGES` in `TranslateService.ts` and ship the
  corresponding JSON in `storage/language/`. Only startup reads catalog files. Request headers
  select among the installed languages.

Throw typed errors from services/repositories/use cases. Let `asyncHandler` + `errorMiddleware` +
`ErrorController` handle REST responses. Socket dispatchers should emit resolved client errors to
the origin socket.

## Logging and metrics

- Use `ILogger` abstraction, not direct `console.*`.
- Include `LogPrefix` and useful context (`gameId`, `actionId`, `actionType`, `userId`, `socketId`)
  where available.
- Use `logger.performance(...)` for timed operations.
- Avoid logging expected client errors as server failures.
- Keep logs safe: no session secrets, raw passwords, tokens, or unnecessary PII.

## Type and import style

- Named exports only. No default exports.
- No `index.ts` barrels or re-exports in server code.
- Use `import type` for type-only imports.
- Prefer `unknown` or typed records over `any`; if an existing boundary still allows `any`, do not
  spread it further.
- Public methods need explicit return types.
- DTO contracts live in `domain/types/dto/` as interfaces when practical.
- Use braces for branches and loops, and separate logical steps with blank lines.
  Prefer names that explain the operation without inspecting its implementation.
- Give shared inputs/results named types instead of repeating inline object shapes.
  For a short list of arguments, prefer positional parameters when they are clearer.
- Keep executable logic out of DTO modules. A module exporting standalone functions
  uses camelCase; class modules use PascalCase.
- Prefer TypeORM repositories/QueryBuilder to raw SQL. Keep a focused raw query only
  when it preserves necessary database behavior or avoids per-row round trips, and
  explain that reason beside it.

## Testing rules

- Jest runs serially (`maxWorkers: 1`).
- Follow `.agents/skills/backend-test-runner/SKILL.md` for the mandatory concise-output, single-test
  diagnostic, and manual `--forceExit` rules.
- For a new backend feature or behavior fix, follow `.agents/skills/backend-smoke-tests/SKILL.md` to
  add one focused E2E smoke case without creating smoke-test churn for behavior-neutral minor
  changes.
- Use `ServerTestHarness` for transport setup; `tests/TestApp.ts` is its lower-level
  implementation and is used directly only by appropriate internal integration tests.
- Read `.agents/skills/backend-e2e/SKILL.md` when writing or reviewing HTTP,
  gameplay/hybrid, dedicated media E2E, or shared scenario helpers.
- For client-perspective Socket.IO scenario/journal tests, follow `tests/e2e/README.md` for
  accepted-action, drain, disposal, and cleanup rules.
- Timer tests must use `TestUtils.expireTimer()`; do not use `setTimeout` as a test synchronization
  mechanism.
- Do not increase test timeouts to hide missing events.
- Backend media ACK tests do not prove actual downloads or browser content hiding.
  See `server/docs/media-download-sync.md` for the current contract and verification boundaries.
- For socket/game changes, cover success, validation failure, permission/role failure, and
  queue-sensitive cases when applicable.

## Important backend references

- `src/shared/di/tokens.ts` — DI tokens.
- `src/bootstrap/bootstrapContainer.ts` — DI/composition root.
- `src/ServeApi.ts` — API server composition.
- `src/application/config/ActionHandlerConfig.ts` — action handler registration.
- `src/application/executors/GameActionExecutor.ts` — queued action execution.
- `src/application/executors/DataMutationProcessor.ts` — declared side effects.
- `src/presentation/controllers/io/SocketActionDispatcher.ts` — socket dispatch loop.
- `src/presentation/controllers/io/SocketActionMap.ts` — socket event map.
- `src/application/ports/realtime/RealtimeGateway.ts` — realtime port.
- `src/presentation/realtime/SocketIORealtimeGateway.ts` — Socket.IO adapter.
- `server/docs/game-action-executor.md` — queue/lock details.
- `server/docs/how-to-add-socket-action.md` — implementation steps.
- `server/docs/final-round-flow.md` — final round behavior.
- `server/docs/media-download-sync.md` — media readiness/sync behavior.

## Stale patterns to reject

Do not follow older docs/snippets that mention these as current architecture:

- `BaseSocketEventHandler<TInput, TOutput>`
- `SocketEventHandlerRegistry`
- `application/Container.ts`
- `presentation/index.ts` as socket registration root
- `domain/orchestrators/GameOrchestrator.ts`

If a task intentionally reintroduces any of them, document the architecture decision and migration
plan first.

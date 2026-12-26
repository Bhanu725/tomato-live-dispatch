# AI assistance record

OpenAI Codex assisted with the TypeScript backend, SQL, tests, simulator, container files, CI, Git operations and written guides using the supplied competition brief and existing package scaffold. The project uses original application code and the dependencies listed in package.json and package-lock.json. No reference repository was copied.

The design uses explicit SQL row locks, a replaceable transactional outbox record, Redis GEO with a separate expiring position, and a model-selected read-only tool with server-rendered answers. The tool-selection implementation is separate from AI used to develop the project.

npm audit initially flagged the original Zod version. Moving to Zod 4 with built-in JSON Schema generation cleared the reported finding. A missing brace in the OpenAPI builder was corrected during compilation. Sandbox process restrictions required a separate local test launch. Later changes limited SSE fan-out and tied the rider-unavailable classification to worker evidence. See [test results](docs/TEST_RESULTS.md) for executed checks.

Human review remains necessary for the lock ordering, status permissions, payment boundaries, public evaluation exposure, provider terms, deployment cost and actual live operation. No claim of personal review or mastery is made on the participant's behalf.

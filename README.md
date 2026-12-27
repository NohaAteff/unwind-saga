<p align="center">
  <img src="docs/logo.png" alt="Unwind Saga" width="160" />
</p>

<h1 align="center">Unwind Saga</h1>

<p align="center">
  <strong>A distributed transaction that knows how to reverse itself.</strong>
</p>

<p align="center">
  A modified implementation of the Saga pattern for distributed money transfers, using Spring Boot, RabbitMQ, PostgreSQL, and React. It coordinates multi-step transfers across independent services and compensates completed steps when a later operation fails.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Java-21-ED8B00?logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Spring_Boot-3.3-6DB33F?logo=springboot&logoColor=white" alt="Spring Boot 3.3" />
  <img src="https://img.shields.io/badge/RabbitMQ-3.13-FF6600?logo=rabbitmq" alt="RabbitMQ" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react" alt="React 19" />
  <img src="https://img.shields.io/badge/License-MIT-black" alt="MIT" />
</p>

<p align="center">
  Based on the original <a href="https://github.com/Mazennaji/unwind">Unwind</a> project by Mazen Naji.
</p>

---

## The problem

Moving money from one account to another sounds like a single operation. Across a microservice system, it is not. It involves multiple independent operations: debit the sender, credit the recipient, and record the transfer in the ledger.

Each operation belongs to a different service, with its own database. There is no single database transaction spanning all services. If a later operation fails after an earlier one succeeds, the system can be left in an inconsistent state.

**Unwind Saga** demonstrates how the Saga pattern addresses this problem. A central orchestrator coordinates the transaction step by step. If a step fails, it executes compensating operations in reverse order to undo the effects of previously completed steps.

A React monitor makes the process visible, showing transfers as they progress and unwind.

## How it works

A transfer of $100 from account A to account B follows an ordered sequence:

| # | Forward step | Service | Compensation |
| :-: | --- | --- | --- |
| 1 | Debit A | account-service | Refund A |
| 2 | Credit B | account-service | Reverse credit B |
| 3 | Record ledger entry | ledger-service | No compensation in this implementation |

If crediting B fails, the orchestrator refunds A. If the ledger operation fails, it reverses the credit to B and then refunds A.

Each saga is persisted as a state machine:

| State | Meaning |
| --- | --- |
| `STARTED` | Saga created and debit dispatched |
| `DEBITED` | Sender debited |
| `CREDITED` | Recipient credited |
| `COMPLETED` | All steps succeeded |
| `COMPENSATING` | A failed step triggered compensation |
| `FAILED` | Compensation completed and the saga was rolled back |

Saga state transitions are persisted in PostgreSQL, allowing the system to track transaction progress.

## Features

- **Distributed transfers:** Move funds between two accounts through independent services.
- **Account balances:** View the available balances of both accounts.
- **Actual debit and credit operations:** Successful transfers update the sender's and recipient's balances.
- **Saga orchestration:** Coordinate the transaction through asynchronous commands and replies.
- **Compensation:** Reverse completed operations when a later step fails.
- **Failure injection:** Trigger failures at selected stages to demonstrate rollback.
- **Live monitoring:** Follow saga progress through the React interface.
- **Operation history:** Inspect recorded operations, including account ID, amount, balance before and after, success status, and processing timestamp.

## Architecture

The orchestrator does not call participant services directly. It publishes commands through RabbitMQ. The target service processes the command and publishes a reply event, allowing the orchestrator to advance the saga.

| Module | Responsibility |
| --- | --- |
| **orchestrator** | Coordinates saga state, dispatches commands, handles compensation, exposes the REST API, and publishes live updates. |
| **account-service** | Manages account balances and executes debit, credit, and compensation operations. Exposes account balances and saga operation history. |
| **ledger-service** | Records completed transfers. |
| **common** | Shared command and event contracts. |
| **frontend** | React interface for transfers, account balances, failure injection, and live saga monitoring. |

## Tech stack

| Layer | Technology |
| --- | --- |
| Language | Java 21 |
| Framework | Spring Boot 3.3 |
| Messaging | RabbitMQ / Spring AMQP |
| Persistence | PostgreSQL / Spring Data JPA |
| Realtime | WebSocket |
| Frontend | React, Vite, TypeScript, Tailwind CSS v4 |
| Build | Multi-module Maven |
| Infrastructure | Docker Compose |

## Run it

### Prerequisites

- Java 21
- Node.js 20+
- Docker Desktop with Docker Compose

### 1. Start infrastructure

```powershell
docker compose up -d
```

### 2. Build the backend

```powershell
.\mvnw.cmd clean install
```

### 3. Start the backend services

Run each command in a separate terminal from the project root:

```powershell
.\mvnw.cmd -pl account-service spring-boot:run
```

```powershell
.\mvnw.cmd -pl ledger-service spring-boot:run
```

```powershell
.\mvnw.cmd -pl orchestrator spring-boot:run
```

### 4. Start the frontend

In another terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open the frontend at:

**http://localhost:5173**

### Available services

| Service | Address |
| --- | --- |
| Frontend | http://localhost:5173 |
| Orchestrator API | http://localhost:8080 |
| RabbitMQ management | http://localhost:15672 |

The initial accounts `acct-A` and `acct-B` are seeded automatically. Their balances are displayed in the interface.

Try a transfer, then inject a failure at the credit or ledger stage to observe the compensation process.

## Design decisions

**Orchestration over choreography.** A central coordinator keeps the transaction lifecycle and compensation logic in one place, making the workflow easier to understand and debug.

**A persisted state machine.** The saga's state and transitions are explicit and stored in PostgreSQL, making transaction progress observable.

**Asynchronous messaging.** RabbitMQ commands and replies decouple the services and allow them to communicate without direct synchronous REST calls.

## Known simplifications

This is an educational implementation, not a production banking system.

- **Illustrative balances:** No double-entry accounting, multiple currencies, or interest calculations.
- **Single orchestrator instance:** Multiple concurrent orchestrator instances would require additional coordination.
- **Successful compensation assumed:** Failed compensation and manual recovery are outside the current scope.
- **Simplified infrastructure:** Demo credentials and local Docker configuration are intended for development, not production deployment.

## Project status

The project demonstrates an end-to-end Saga workflow, including successful transfers, injected failures, compensating operations, account balance updates, and operation monitoring.

## License

Released under the MIT License. See [LICENSE](./LICENSE).


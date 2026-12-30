import { useEffect, useMemo, useRef, useState } from "react";
import type { ExecutionEvent, SagaView } from "./types";

const HOST = window.location.hostname;
const API = `http://${HOST}:8080`;
const WS = `ws://${HOST}:8080/ws/sagas`;
const WS_EVENTS = `ws://${HOST}:8080/ws/events`;

type View = "overview" | "explorer" | "inspector" | "live";
type StepStatus = "success" | "active" | "failed" | "compensation" | "pending";

const STATE_META: Record<string, { label: string; color: string }> = {
  STARTED: { label: "Started", color: "var(--color-violet)" },
  DEBITED: { label: "Debited", color: "var(--color-violet)" },
  CREDITED: { label: "Credited", color: "var(--color-violet)" },
  COMPLETED: { label: "Completed", color: "var(--color-teal)" },
  REVERSING_CREDIT: { label: "Reversing credit", color: "var(--color-amber)" },
  REFUNDING_DEBIT: { label: "Refunding debit", color: "var(--color-amber)" },
  COMPENSATED: { label: "Compensated", color: "var(--color-teal)" },
  FAILED: { label: "Failed", color: "var(--color-rose)" },
  COMPENSATION_FAILED: { label: "Compensation failed", color: "var(--color-rose)" },
};

const FORWARD_STEPS = [
  { key: "DEBIT", title: "Debit account", service: "Account Service", description: "Withdraw funds from the sender." },
  { key: "CREDIT", title: "Credit account", service: "Account Service", description: "Deposit funds into the recipient account." },
  { key: "LEDGER", title: "Record ledger", service: "Ledger Service", description: "Persist the completed transfer record." },
];

const COMPENSATION_STEPS = [
  { key: "REVERSE_CREDIT", title: "Reverse credit", service: "Account Service", description: "Remove the recipient credit." },
  { key: "REFUND", title: "Refund debit", service: "Account Service", description: "Restore the sender's original balance." },
];

function getForwardStatuses(saga: SagaView): StepStatus[] {
  const state = saga.state;
  const fail = saga.failStep;

  if (state === "COMPLETED") return ["success", "success", "success"];
  if (state === "STARTED") return ["active", "pending", "pending"];
  if (state === "DEBITED") return ["success", "active", "pending"];
  if (state === "CREDITED") return ["success", "success", "active"];

  if (state === "FAILED" && fail === "DEBIT") {
    return ["failed", "pending", "pending"];
  }

  if (fail === "CREDIT" && ["COMPENSATED", "REFUNDING_DEBIT", "COMPENSATION_FAILED"].includes(state)) {
    return ["success", "failed", "pending"];
  }

  if (fail === "LEDGER" && ["REVERSING_CREDIT", "REFUNDING_DEBIT", "COMPENSATED", "COMPENSATION_FAILED"].includes(state)) {
    return ["success", "success", "failed"];
  }

  if (state === "COMPENSATED") {
    return ["success", "success", "failed"];
  }

  if (state === "COMPENSATION_FAILED") {
    if (fail === "CREDIT") return ["success", "failed", "pending"];
    if (fail === "LEDGER") return ["success", "success", "failed"];
  }

  return ["pending", "pending", "pending"];
}

function getCompensationStatuses(saga: SagaView): StepStatus[] {
  const state = saga.state;

  if (saga.failStep === "DEBIT" || state === "FAILED") {
    return ["pending", "pending"];
  }

  if (saga.failStep === "CREDIT") {
    if (state === "REFUNDING_DEBIT") return ["pending", "active"];
    if (state === "COMPENSATED") return ["pending", "success"];
    if (state === "COMPENSATION_FAILED") return ["pending", "failed"];
    return ["pending", "pending"];
  }

  if (saga.failStep === "LEDGER") {
    if (state === "REVERSING_CREDIT") return ["active", "pending"];
    if (state === "REFUNDING_DEBIT") return ["success", "active"];
    if (state === "COMPENSATED") return ["success", "success"];
    if (state === "COMPENSATION_FAILED") return ["success", "failed"];
  }

  return ["pending", "pending"];
}

function formatDate(value: string): string {
  if (!value) return "Not available";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString();
}

function money(value: number): string {
  return Number(value).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function statusFor(saga: SagaView) {
  return STATE_META[saga.state] ?? {
    label: saga.state || "Unknown",
    color: "var(--color-mist)",
  };
}

function App() {
  const [sagas, setSagas] = useState<Record<string, SagaView>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<View>("overview");
  const [connected, setConnected] = useState(false);
  const [amount, setAmount] = useState("100.00");
  const [fromAccount, setFromAccount] = useState("acct-A");
  const [toAccount, setToAccount] = useState("acct-B");
  const [failStep, setFailStep] = useState("NONE");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const wsRef = useRef<WebSocket | null>(null);
  const [executionEvents, setExecutionEvents] = useState<ExecutionEvent[]>([]);
  const [eventsConnected, setEventsConnected] = useState(false);

  useEffect(() => {
    let alive = true;
    let socket: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    function connectEvents() {
      if (!alive) return;
      socket = new WebSocket(WS_EVENTS);

      socket.onopen = () => {
        if (alive) setEventsConnected(true);
      };

      socket.onmessage = (message) => {
        try {
          const event = JSON.parse(message.data) as ExecutionEvent;
          if (!event?.sagaId || !event?.eventType) return;
          setExecutionEvents(previous => [...previous, event].slice(-200));
        } catch {
          console.error("Invalid execution event received.");
        }
      };

      socket.onclose = () => {
        if (!alive) return;
        setEventsConnected(false);
        reconnectTimer = setTimeout(connectEvents, 1500);
      };

      socket.onerror = () => {
        if (alive) setEventsConnected(false);
      };
    }

    connectEvents();

    return () => {
      alive = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

    fetch(`${API}/transfers`)
      .then((response) => {
        if (!response.ok) throw new Error("Could not load transfers.");
        return response.json();
      })
      .then((data: SagaView[]) => {
        if (!alive || !Array.isArray(data)) return;
        setError("");
        const map: Record<string, SagaView> = {};
        for (const saga of data) map[saga.id] = saga;
        setSagas(map);
        const newest = [...data].sort((a, b) =>
          (b.updatedAt || "").localeCompare(a.updatedAt || "")
        )[0];
        if (newest) setSelectedId((current) => current ?? newest.id);
      })
      .catch(() => {
        if (alive) setError("Could not load existing transfers. Check that the orchestrator is running.");
      });

    function openSocket() {
      if (!alive) return;
      const ws = new WebSocket(WS);
      wsRef.current = ws;

      ws.onopen = () => {
        if (alive) setConnected(true);
      };

      ws.onclose = () => {
        if (!alive) return;
        setConnected(false);
        reconnectTimer = setTimeout(openSocket, 1500);
      };

      ws.onerror = () => {
        if (alive) setConnected(false);
      };

      ws.onmessage = (event) => {
        try {
          const saga = JSON.parse(event.data) as SagaView;
          if (!saga?.id) return;
          setSagas((previous) => ({ ...previous, [saga.id]: saga }));
          setSelectedId((current) => current ?? saga.id);
        } catch {
          console.error("Received an invalid Saga update.");
        }
      };
    }

    openSocket();

    return () => {
      alive = false;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  const list = useMemo(
    () =>
      Object.values(sagas).sort((a, b) =>
        (b.updatedAt || "").localeCompare(a.updatedAt || "")
      ),
    [sagas]
  );

  const selected = selectedId ? sagas[selectedId] ?? null : null;

  const completed = list.filter((s) => s.state === "COMPLETED").length;
  const compensated = list.filter((s) => s.state === "COMPENSATED").length;
  const failed = list.filter((s) =>
    ["FAILED", "COMPENSATION_FAILED"].includes(s.state)
  ).length;
  const inProgress = list.filter((s) =>
    ["STARTED", "DEBITED", "CREDITED", "REVERSING_CREDIT", "REFUNDING_DEBIT"].includes(s.state)
  ).length;

  async function startTransfer() {
    const numericAmount = Number(amount);

    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      setError("Enter a valid amount greater than zero.");
      return;
    }

    if (!fromAccount.trim() || !toAccount.trim() || fromAccount === toAccount) {
      setError("Choose two different account IDs.");
      return;
    }

    setSending(true);
    setError("");

    try {
      const response = await fetch(`${API}/transfers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fromAccount: fromAccount.trim(),
          toAccount: toAccount.trim(),
          amount: numericAmount,
          failStep,
        }),
      });

      if (!response.ok) {
        const message = await response.text();
        throw new Error(message || `Transfer request failed (${response.status}).`);
      }

      const result = await response.json();
      if (result.sagaId) {
        setSelectedId(result.sagaId);
      }
      setView("explorer");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not submit transfer.");
    } finally {
      setSending(false);
    }
  }

  function openSaga(saga: SagaView, target: View = "explorer") {
    setSelectedId(saga.id);
    setView(target);
  }

  return (
    <div className="app-shell">
      <div className="app-container">
        <header className="topbar">
          <div className="brand">
            <ThreadMark />
            <div>
              <div className="brand-name">unwind</div>
              <div className="brand-subtitle">Saga execution explorer</div>
            </div>
          </div>
          <div className="connection-indicator">
            <span
              className="connection-dot"
              style={{
                background: connected ? "var(--color-teal)" : "var(--color-amber)",
                boxShadow: connected ? "0 0 10px var(--color-teal)" : "none",
              }}
            />
            {connected ? "WebSocket live" : "Connecting"}
          </div>
        </header>

        <div className="page-heading">
          <div>
            <div className="eyebrow">Distributed transactions / Orchestration pattern</div>
            <h1>See every transaction unfold.</h1>
            <p>
              Explore how independent services coordinate a transfer, handle failures,
              and compensate completed operations when a transaction cannot finish.
            </p>
          </div>
        </div>

        <nav className="view-tabs" aria-label="Application views">
          <button className={`view-tab ${view === "overview" ? "active" : ""}`} onClick={() => setView("overview")}>
            Overview
          </button>
          <button className={`view-tab ${view === "explorer" ? "active" : ""}`} onClick={() => setView("explorer")}>
            Execution explorer
          </button>
          <button className={`view-tab ${view === "inspector" ? "active" : ""}`} onClick={() => setView("inspector")}>
            Transaction inspector
          </button>
          <button className={`view-tab ${view === "live" ? "active" : ""}`} onClick={() => setView("live")}>
            Live Execution
          </button>
        </nav>

        {error && (
          <div className="panel" style={{ padding: 14, marginBottom: 18, borderColor: "var(--color-rose)", color: "var(--color-rose)", fontSize: 12 }}>
            {error}
            <button onClick={() => setError("")} style={{ float: "right", color: "inherit" }}>Dismiss</button>
          </div>
        )}

        {view === "overview" && (
          <Overview
            list={list}
            selected={selected}
            completed={completed}
            compensated={compensated}
            failed={failed}
            inProgress={inProgress}
            amount={amount}
            setAmount={setAmount}
            fromAccount={fromAccount}
            setFromAccount={setFromAccount}
            toAccount={toAccount}
            setToAccount={setToAccount}
            failStep={failStep}
            setFailStep={setFailStep}
            sending={sending}
            startTransfer={startTransfer}
            openSaga={openSaga}
          />
        )}

        {view === "explorer" && (
          <Explorer
            list={list}
            selected={selected}
            selectedId={selectedId}
            openSaga={openSaga}
            openInspector={() => setView("inspector")}
          />
        )}

        {view === "inspector" && (
          <Inspector
            list={list}
            selected={selected}
            selectedId={selectedId}
            openSaga={openSaga}
          />
        )}

        {view === "live" && (
          <LiveExecution
            events={executionEvents}
            connected={eventsConnected}
            selectedId={selectedId}
          />
        )}

        <footer className="app-footer">
          <span>ORCHESTRATION-BASED SAGA PATTERN</span>
          <span>SPRING BOOT · RABBITMQ · POSTGRESQL · REACT</span>
        </footer>
      </div>
    </div>
  );
}

function LiveExecution(props: {
  events: ExecutionEvent[];
  connected: boolean;
  selectedId: string | null;
}) {
  const events = props.events.filter(
    event => !props.selectedId || event.sagaId === props.selectedId
  );
  const latest = events.length ? events[events.length - 1] : null;

  const nodes = [
    { name: "Client", detail: "Transfer request" },
    { name: "Orchestrator", detail: "Saga coordination" },
    { name: "RabbitMQ", detail: "Command and reply queues" },
    { name: "Account Service", detail: "Debit / credit / compensation" },
    { name: "Ledger Service", detail: "Ledger persistence" },
    { name: "PostgreSQL", detail: "Durable records" },
  ];

  const statusColor = (status: string) => {
    if (status === "FAILED") return "var(--color-rose)";
    if (status === "SUCCESS" || status === "SENT") return "var(--color-teal)";
    return "var(--color-amber)";
  };

  return (
    <div className="space-y-5">
      <section className="panel" style={{ padding: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div>
            <div className="eyebrow">Distributed system / live telemetry</div>
            <h2 className="font-semibold mt-1">Live execution flow</h2>
            <p style={{ color: "var(--color-mist)", fontSize: 12, marginTop: 5 }}>
              Events are received from the services through a dedicated RabbitMQ queue and WebSocket.
            </p>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 11, color: props.connected ? "var(--color-teal)" : "var(--color-amber)" }}>
            <span className="connection-dot" style={{ background: props.connected ? "var(--color-teal)" : "var(--color-amber)" }} />
            {props.connected ? "Live event connection" : "Connecting"}
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))", gap: 10, marginTop: 20 }}>
          {nodes.map((node, index) => {
            const active = latest && (
              latest.source.toLowerCase().includes(node.name.toLowerCase()) ||
              latest.target.toLowerCase().includes(node.name.toLowerCase())
            );
            return (
              <div key={node.name} style={{
                border: `1px solid ${active ? "var(--color-violet)" : "rgba(255,255,255,0.09)"}`,
                borderRadius: 12,
                padding: 12,
                background: active ? "rgba(139,92,246,0.12)" : "rgba(255,255,255,0.025)",
                boxShadow: active ? "0 0 18px rgba(139,92,246,0.12)" : "none",
                transition: "all 180ms ease"
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                  <span style={{ width: 7, height: 7, borderRadius: 20, background: active ? "var(--color-violet)" : "var(--color-mist)" }} />
                  <span style={{ fontSize: 12, fontWeight: 650 }}>{node.name}</span>
                </div>
                <div style={{ fontSize: 10, color: "var(--color-mist)", marginTop: 6 }}>{node.detail}</div>
                {index < nodes.length - 1 && <div style={{ fontSize: 9, color: "var(--color-mist)", marginTop: 8 }}>SYSTEM COMPONENT</div>}
              </div>
            );
          })}
        </div>

        {latest && (
          <div style={{ marginTop: 16, padding: 13, borderRadius: 10, background: "rgba(139,92,246,0.09)", border: "1px solid rgba(139,92,246,0.25)" }}>
            <div className="eyebrow">Latest event</div>
            <div style={{ fontSize: 13, fontWeight: 650, marginTop: 5 }}>{latest.eventType.replaceAll("_", " ")}</div>
            <div style={{ fontSize: 11, color: "var(--color-mist)", marginTop: 5 }}>
              {latest.source} → {latest.target} · {latest.step}
            </div>
          </div>
        )}
      </section>

      <section className="panel" style={{ padding: 18 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div>
            <div className="eyebrow">RabbitMQ / ordered event feed</div>
            <h3 className="font-semibold mt-1">Execution timeline</h3>
          </div>
          <span style={{ fontSize: 11, color: "var(--color-mist)" }}>{events.length} events</span>
        </div>

        {events.length === 0 ? (
          <div style={{ marginTop: 15, padding: 18, borderRadius: 10, background: "rgba(255,255,255,0.025)", color: "var(--color-mist)", fontSize: 12 }}>
            No events for the selected transfer yet. Start a new transfer to see commands, service processing, replies, and compensation events appear here.
          </div>
        ) : (
          <div style={{ display: "grid", gap: 9, marginTop: 15, maxHeight: 620, overflowY: "auto" }}>
            {events.map((event, index) => (
              <div key={`${event.sagaId}-${event.eventType}-${event.timestamp}-${index}`} style={{
                display: "grid",
                gridTemplateColumns: "minmax(125px, 1fr) minmax(130px, 1.2fr) auto",
                gap: 10,
                alignItems: "center",
                padding: 12,
                borderRadius: 10,
                background: "rgba(255,255,255,0.025)",
                border: "1px solid rgba(255,255,255,0.06)"
              }}>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 650 }}>{event.eventType.replaceAll("_", " ")}</div>
                  <div style={{ fontSize: 10, color: "var(--color-mist)", marginTop: 4 }}>{event.step}</div>
                </div>
                <div>
                  <div style={{ fontSize: 10 }}>{event.source} → {event.target}</div>
                  <div style={{ fontSize: 9, color: "var(--color-mist)", marginTop: 4 }}>{event.queue}</div>
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 10, color: statusColor(event.status) }}>{event.status}</div>
                  <div style={{ fontSize: 9, color: "var(--color-mist)", marginTop: 4 }}>
                    {event.timestamp ? new Date(event.timestamp).toLocaleTimeString() : ""}
                  </div>
                </div>
                {event.detail && <div style={{ gridColumn: "1 / -1", fontSize: 10, color: "var(--color-mist)" }}>{event.detail}</div>}
                {event.accountId && <div style={{ gridColumn: "1 / -1", fontSize: 10, color: "var(--color-mist)" }}>
                  Account: {event.accountId}
                  {event.balanceBefore != null && event.balanceAfter != null
                    ? ` · Balance ${event.balanceBefore} → ${event.balanceAfter}`
                    : ""}
                </div>}
              </div>
            )).reverse()}
          </div>
        )}
      </section>
    </div>
  );
}
function Overview(props: {
  list: SagaView[];
  selected: SagaView | null;
  completed: number;
  compensated: number;
  failed: number;
  inProgress: number;
  amount: string;
  setAmount: (value: string) => void;
  fromAccount: string;
  setFromAccount: (value: string) => void;
  toAccount: string;
  setToAccount: (value: string) => void;
  failStep: string;
  setFailStep: (value: string) => void;
  sending: boolean;
  startTransfer: () => void;
  openSaga: (saga: SagaView, target?: View) => void;
}) {
  return (
    <div className="space-y-5">
      <div className="metric-grid">
        <Metric label="Total sagas" value={props.list.length} color="#eef1f7" />
        <Metric label="In progress" value={props.inProgress} color="var(--color-violet)" />
        <Metric label="Completed" value={props.completed} color="var(--color-teal)" />
        <Metric label="Compensated" value={props.compensated} color="var(--color-amber)" />
      </div>

      <div className="content-grid">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Transaction simulator</div>
              <div className="font-semibold mt-1">Create a transfer</div>
            </div>
            <span className="status-pill" style={{ color: "var(--color-violet)" }}>Demo controls</span>
          </div>
          <div className="panel-body space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="form-field">
                <label>Source account</label>
                <input className="form-control" value={props.fromAccount} onChange={(e) => props.setFromAccount(e.target.value)} />
              </div>
              <div className="form-field">
                <label>Destination account</label>
                <input className="form-control" value={props.toAccount} onChange={(e) => props.setToAccount(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="form-field">
                <label>Transfer amount</label>
                <input className="form-control" type="number" min="0.01" step="0.01" value={props.amount} onChange={(e) => props.setAmount(e.target.value)} />
              </div>
              <div className="form-field">
                <label>Inject failure at</label>
                <select className="form-control" value={props.failStep} onChange={(e) => props.setFailStep(e.target.value)}>
                  <option value="NONE">No failure</option>
                  <option value="DEBIT">Debit</option>
                  <option value="CREDIT">Credit</option>
                  <option value="LEDGER">Ledger</option>
                </select>
              </div>
            </div>
            <button className="primary-button w-full" disabled={props.sending} onClick={props.startTransfer}>
              {props.sending ? "Submitting transfer..." : "Run transfer"}
            </button>
            <p className="text-xs leading-relaxed" style={{ color: "var(--color-mist)" }}>
              Failure injection uses the backend's existing failStep option. The request is processed by the real orchestrator.
            </p>
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">System summary</div>
              <div className="font-semibold mt-1">Execution outcomes</div>
            </div>
          </div>
          <div className="panel-body detail-list">
            <DetailRow label="Completed" value={String(props.completed)} color="var(--color-teal)" />
            <DetailRow label="Compensated" value={String(props.compensated)} color="var(--color-amber)" />
            <DetailRow label="Failed" value={String(props.failed)} color="var(--color-rose)" />
            <DetailRow label="In progress" value={String(props.inProgress)} color="var(--color-violet)" />
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">Live transaction registry</div>
            <div className="font-semibold mt-1">Recent Sagas</div>
          </div>
          <span className="mono text-xs" style={{ color: "var(--color-mist)" }}>{props.list.length} records</span>
        </div>
        <div className="panel-body">
          {props.list.length === 0 ? (
            <div className="empty-state">No transactions yet. Run a transfer to start the demonstration.</div>
          ) : (
            <div className="saga-list">
              {props.list.map((saga) => (
                <SagaListItem key={saga.id} saga={saga} selected={props.selected?.id === saga.id} onClick={() => props.openSaga(saga, "explorer")} />
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function Explorer(props: {
  list: SagaView[];
  selected: SagaView | null;
  selectedId: string | null;
  openSaga: (saga: SagaView, target?: View) => void;
  openInspector: () => void;
}) {
  const [playbackIndex, setPlaybackIndex] = useState(0);

  useEffect(() => {
    setPlaybackIndex(0);
  }, [props.selected?.id, props.selected?.state]);

  if (!props.selected) {
    return (
      <div className="empty-state">
        Select a Saga from the overview, or create a transfer to explore its execution.
      </div>
    );
  }

  const saga = props.selected;
  const meta = statusFor(saga);
  const forward = getForwardStatuses(saga);
  const compensation = getCompensationStatuses(saga);
  const needsCompensation = saga.failStep !== "NONE" || ["REVERSING_CREDIT", "REFUNDING_DEBIT", "COMPENSATED", "COMPENSATION_FAILED"].includes(saga.state);

  return (
    <div className="explorer-grid">
      <div className="space-y-4 min-w-0">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Selected transaction</div>
              <div className="font-semibold mt-1 mono">{saga.id}</div>
            </div>
            <StatusPill saga={saga} />
          </div>
          <div className="panel-body">
            <div className="grid grid-cols-3 gap-3">
              <SummaryValue label="Amount" value={`$${money(saga.amount)}`} />
              <SummaryValue label="From" value={saga.fromAccount} />
              <SummaryValue label="To" value={saga.toAccount} />
            </div>
            <div className="mt-5 flex flex-wrap gap-2">
              <button className="view-tab active" onClick={props.openInspector}>Open transaction inspector →</button>
              <span className="text-xs self-center" style={{ color: "var(--color-mist)" }}>Updated {formatDate(saga.updatedAt)}</span>
            </div>
          </div>
        </section>

        <AccountTransfer saga={saga} playbackIndex={playbackIndex} />

        <GuidedPlayback
          saga={saga}
          index={playbackIndex}
          onIndexChange={setPlaybackIndex}
        />

        <OrchestrationGraph saga={saga} playbackIndex={playbackIndex} />

        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Forward execution</div>
              <div className="font-semibold mt-1">Transaction steps</div>
            </div>
            <span className="text-xs" style={{ color: "var(--color-mist)" }}>Debit → Credit → Ledger</span>
          </div>
          <div className="panel-body space-y-3">
            {FORWARD_STEPS.map((step, index) => (
              <StepCard key={step.key} number={index + 1} step={step} status={forward[index]} />
            ))}
          </div>
        </section>

        {needsCompensation && (
          <section className="panel">
            <div className="panel-heading">
              <div>
                <div className="eyebrow">Recovery workflow</div>
                <div className="font-semibold mt-1">Compensation steps</div>
              </div>
              <span className="status-pill" style={{ color: "var(--color-amber)" }}>Reverse order</span>
            </div>
            <div className="panel-body space-y-3">
              {COMPENSATION_STEPS.map((step, index) => (
                <StepCard key={step.key} number={index + 1} step={step} status={compensation[index]} />
              ))}
              <p className="text-xs leading-relaxed" style={{ color: "var(--color-mist)" }}>
                Compensation is performed in reverse order of the successful forward operations. The displayed step statuses are interpreted from the latest persisted Saga state.
              </p>
            </div>
          </section>
        )}

        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Execution result</div>
              <div className="font-semibold mt-1">Current Saga outcome</div>
            </div>
          </div>
          <div className="panel-body">
            <div className="text-lg font-semibold" style={{ color: meta.color }}>{meta.label}</div>
            <p className="text-sm mt-2 leading-relaxed" style={{ color: "var(--color-mist)" }}>
              {outcomeDescription(saga)}
            </p>
            {saga.detail && (
              <div className="mt-4 rounded-xl p-3 mono text-xs leading-relaxed break-words" style={{ background: "var(--color-ink)", color: "var(--color-mist)" }}>
                {saga.detail}
              </div>
            )}
          </div>
        </section>
      </div>

      <aside className="space-y-4">
        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Distributed system</div>
              <div className="font-semibold mt-1">Service topology</div>
            </div>
          </div>
          <div className="panel-body">
            <ServiceTopology />
          </div>
        </section>

        <section className="panel">
          <div className="panel-heading">
            <div>
              <div className="eyebrow">Transaction metadata</div>
              <div className="font-semibold mt-1">Execution context</div>
            </div>
          </div>
          <div className="panel-body detail-list">
            <DetailRow label="Saga ID" value={saga.id.slice(0, 13) + "..."} />
            <DetailRow label="Source" value={saga.fromAccount} />
            <DetailRow label="Destination" value={saga.toAccount} />
            <DetailRow label="Amount" value={`$${money(saga.amount)}`} />
            <DetailRow label="Failure injection" value={saga.failStep} />
            <DetailRow label="Current state" value={saga.state} color={meta.color} />
          </div>
        </section>

        <section className="panel">
          <div className="panel-body">
            <div className="eyebrow">Data availability</div>
            <div className="text-sm font-semibold mt-2">Live Saga snapshot</div>
            <p className="text-xs mt-2 leading-relaxed" style={{ color: "var(--color-mist)" }}>
              This view uses persisted Saga fields and WebSocket snapshots. Individual RabbitMQ delivery timestamps, message payloads, and account balance history are not exposed by the current API.
            </p>
          </div>
        </section>
      </aside>
    </div>
  );
}

type AccountBalance = {
  id: string;
  balance: number;
};

type AccountOperation = {
  operationType: string;
  accountId: string | null;
  balanceBefore: number | null;
  balanceAfter: number | null;
  success: boolean;
  detail: string;
  processedAt: string;
};

function AccountTransfer({ saga, playbackIndex }: {
  saga: SagaView;
  playbackIndex: number;
}) {
  const [accounts, setAccounts] = useState<AccountBalance[]>([]);
  const [operations, setOperations] = useState<AccountOperation[]>([]);
  const [loading, setLoading] = useState(true);
  const [balanceError, setBalanceError] = useState("");
  const [historyError, setHistoryError] = useState("");

  useEffect(() => {
    let alive = true;

    async function loadData() {
      try {
        const response = await fetch(`${`http://${HOST}:8081`}/accounts`);
        if (!response.ok) throw new Error();

        const data = (await response.json()) as AccountBalance[];
        if (alive) {
          setAccounts(data);
          setBalanceError("");
          setLoading(false);
        }
      } catch {
        if (alive) {
          setBalanceError("Could not retrieve live account balances.");
          setLoading(false);
        }
      }

      try {
        const response = await fetch(
          `http://${HOST}:8081/accounts/operations?sagaId=${encodeURIComponent(saga.id)}`
        );
        if (!response.ok) throw new Error();

        const data = (await response.json()) as AccountOperation[];
        if (alive) {
          setOperations(data);
          setHistoryError("");
        }
      } catch {
        if (alive) {
          setHistoryError("Could not retrieve recorded balance movements.");
        }
      }
    }

    loadData();
    const timer = window.setInterval(loadData, 2000);

    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [saga.id]);

  const source = accounts.find((account) => account.id === saga.fromAccount);
  const destination = accounts.find((account) => account.id === saga.toAccount);

  const playbackStages = buildPlaybackStages(saga);

  function operationStageIndex(operation: AccountOperation): number {
    const titles: Record<string, string[]> = {
      DEBIT: ["Debit confirmed", "Debit failed"],
      CREDIT: ["Credit confirmed", "Credit failed"],
      REVERSE_CREDIT: ["Credit reversed"],
      REFUND: [
        "Refund confirmed",
        "Debit refunded",
        "Refund failed",
        "Debit refund failed"
      ]
    };

    const matchingTitles = titles[operation.operationType] ?? [];
    return playbackStages.findIndex(stage => matchingTitles.includes(stage.title));
  }

  function balanceAtPlayback(accountId: string, liveBalance: number): number {
    const accountOperations = operations.filter(
      operation => operation.accountId === accountId
    );

    const firstSnapshot = accountOperations.find(
      operation => operation.balanceBefore !== null
    );

    if (!firstSnapshot) return liveBalance;

    let balance = Number(firstSnapshot.balanceBefore);

    for (const operation of accountOperations) {
      const stageIndex = operationStageIndex(operation);

      if (
        stageIndex !== -1 &&
        stageIndex <= playbackIndex &&
        operation.balanceAfter !== null
      ) {
        balance = Number(operation.balanceAfter);
      }
    }

    return balance;
  }

  const sourceDisplayBalance = source
    ? balanceAtPlayback(saga.fromAccount, source.balance)
    : null;

  const destinationDisplayBalance = destination
    ? balanceAtPlayback(saga.toAccount, destination.balance)
    : null;

  const hasRecordedHistory = operations.some(
    operation =>
      operation.balanceBefore !== null &&
      operation.balanceAfter !== null
  );

  const debitConfirmed = [
    "DEBITED",
    "CREDITED",
    "COMPLETED",
    "REVERSING_CREDIT",
    "REFUNDING_DEBIT",
    "COMPENSATED",
    "COMPENSATION_FAILED",
  ].includes(saga.state);

  const debitFailed = saga.state === "FAILED" && saga.failStep === "DEBIT";

  const creditConfirmed =
    saga.state === "COMPLETED" ||
    (saga.failStep === "LEDGER" &&
      ["CREDITED", "REVERSING_CREDIT", "REFUNDING_DEBIT", "COMPENSATED", "COMPENSATION_FAILED"].includes(saga.state));

  const creditFailed =
    saga.failStep === "CREDIT" &&
    ["REFUNDING_DEBIT", "COMPENSATED", "COMPENSATION_FAILED"].includes(saga.state);

  const creditReversed =
    saga.failStep === "LEDGER" &&
    ["COMPENSATED", "COMPENSATION_FAILED"].includes(saga.state);

  const debitRefunded =
    saga.state === "COMPENSATED" &&
    ["CREDIT", "LEDGER"].includes(saga.failStep);

  function operationLabel(
    confirmed: boolean,
    failed: boolean,
    reversed: boolean,
    refunded: boolean
  ) {
    if (reversed) return "Credited, then reversed";
    if (refunded) return "Debited, then refunded";
    if (failed) return "Failed";
    if (confirmed) return "Confirmed";
    return "Not yet confirmed";
  }

  const sourceStatus = operationLabel(
    debitConfirmed,
    debitFailed,
    false,
    debitRefunded
  );

  const destinationStatus = operationLabel(
    creditConfirmed,
    creditFailed,
    creditReversed,
    false
  );

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">Account movement</div>
          <div className="font-semibold mt-1">Actual account balances</div>
        </div>
        <span className="status-pill" style={{ color: "var(--color-teal)" }}>
          Live database values
        </span>
      </div>

      <div className="panel-body space-y-4">
        {loading ? (
          <div className="empty-state">Loading account balances...</div>
        ) : balanceError ? (
          <div className="text-sm" style={{ color: "var(--color-rose)" }}>
            {balanceError}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3">
              <div className="rounded-xl p-4 min-w-0" style={{ background: "var(--color-ink)", border: "1px solid var(--color-edge)" }}>
                <div className="eyebrow">Source account</div>
                <div className="font-semibold mt-2">{saga.fromAccount}</div>
                <div className="text-2xl font-semibold mono mt-3" style={{ color: "var(--color-rose)" }}>
                  {sourceDisplayBalance !== null ? `$${money(sourceDisplayBalance)}` : "Unavailable"}
                </div>
                <div className="text-xs mt-2" style={{ color: "var(--color-mist)" }}>
                  {sourceStatus}
                </div>
              </div>

              <div className="rounded-xl p-4 min-w-0" style={{ background: "var(--color-ink)", border: "1px solid var(--color-edge)" }}>
                <div className="eyebrow">Destination account</div>
                <div className="font-semibold mt-2">{saga.toAccount}</div>
                <div className="text-2xl font-semibold mono mt-3" style={{ color: "var(--color-teal)" }}>
                  {destinationDisplayBalance !== null ? `$${money(destinationDisplayBalance)}` : "Unavailable"}
                </div>
                <div className="text-xs mt-2" style={{ color: "var(--color-mist)" }}>
                  {destinationStatus}
                </div>
              </div>
            </div>

            <div className="rounded-xl p-4 text-center" style={{ background: "var(--color-ink)" }}>
              <div className="eyebrow">Transfer amount</div>
              <div className="text-2xl font-semibold mono mt-2">
                ${money(saga.amount)}
              </div>
              <div className="flex items-center justify-center gap-3 mt-3">
                <span className="text-xs" style={{ color: "var(--color-rose)" }}>
                  {debitConfirmed ? "Debit confirmed" : debitFailed ? "Debit failed" : "Debit pending"}
                </span>
                <span className="text-lg" style={{ color: "var(--color-violet)" }}>→</span>
                <span className="text-xs" style={{ color: "var(--color-teal)" }}>
                  {creditReversed ? "Credit reversed" : creditConfirmed ? "Credit confirmed" : creditFailed ? "Credit failed" : "Credit pending"}
                </span>
              </div>
            </div>
          </>
        )}

        <p className="text-xs leading-relaxed" style={{ color: "var(--color-mist)" }}>
          Balance movements follow the guided playback using the account service's recorded before-and-after values.
          {historyError ? ` ${historyError}` : !hasRecordedHistory
            ? " Historical snapshots are unavailable for this Saga; run a new transfer to record them."
            : " Historical values are backend-recorded, not calculated by the frontend."}
        </p>
      </div>
    </section>
  );
}
function buildPlaybackStages(saga: SagaView) {
  type Stage = {
    title: string;
    service: string;
    detail: string;
    status: "success" | "failed" | "active";
  };

  const ok = (title: string, service: string, detail: string): Stage =>
    ({ title, service, detail, status: "success" });

  const failed = (title: string, service: string, detail: string): Stage =>
    ({ title, service, detail, status: "failed" });

  const active = (title: string, service: string, detail: string): Stage =>
    ({ title, service, detail, status: "active" });

  const created = ok(
    "Saga initiated",
    "Orchestrator",
    "The transfer request was accepted and a Saga instance was created."
  );

  const debit = ok(
    "Debit confirmed",
    "Account Service",
    `The backend Saga state indicates that the debit step succeeded for ${saga.fromAccount}.`
  );

  const credit = ok(
    "Credit confirmed",
    "Account Service",
    `The backend Saga state indicates that the credit step succeeded for ${saga.toAccount}.`
  );

  const ledger = ok(
    "Ledger recorded",
    "Ledger Service",
    "The backend reports that the forward workflow reached its completed state."
  );

  if (saga.state === "COMPLETED") {
    return [
      created,
      debit,
      credit,
      ledger,
      ok("Transfer completed", "Orchestrator", "The Saga reached COMPLETED.")
    ];
  }

  if (saga.state === "COMPENSATED") {
    if (saga.failStep === "CREDIT") {
      return [
        created,
        debit,
        failed("Credit failed", "Account Service", "The configured credit operation failed."),
        ok("Refund confirmed", "Account Service", "The sender debit was successfully refunded."),
        ok("Compensation completed", "Orchestrator", "The Saga reached COMPENSATED.")
      ];
    }

    return [
      created,
      debit,
      credit,
      failed("Ledger failed", "Ledger Service", "The configured ledger operation failed."),
      ok("Credit reversed", "Account Service", "The recipient credit was successfully reversed."),
      ok("Debit refunded", "Account Service", "The sender's original debit was successfully refunded."),
      ok("Compensation completed", "Orchestrator", "The Saga reached COMPENSATED.")
    ];
  }

  if (saga.state === "FAILED" && saga.failStep === "DEBIT") {
    return [
      created,
      failed("Debit failed", "Account Service", "The configured debit operation failed."),
      failed("Saga failed", "Orchestrator", "The Saga ended in FAILED.")
    ];
  }

  if (saga.state === "COMPENSATION_FAILED") {
    if (saga.failStep === "CREDIT") {
      return [
        created,
        debit,
        failed("Credit failed", "Account Service", "The configured credit operation failed."),
        failed("Refund failed", "Account Service", "The compensation workflow did not complete successfully."),
        failed("Compensation failed", "Orchestrator", "The Saga reached COMPENSATION_FAILED.")
      ];
    }

    return [
      created,
      debit,
      credit,
      failed("Ledger failed", "Ledger Service", "The configured ledger operation failed."),
      ok("Credit reversed", "Account Service", "The recipient credit reversal succeeded."),
      failed("Debit refund failed", "Account Service", "The compensation workflow did not complete successfully."),
      failed("Compensation failed", "Orchestrator", "The Saga reached COMPENSATION_FAILED.")
    ];
  }

  if (saga.state === "STARTED") {
    return [
      created,
      active("Debit in progress", "Account Service", "Waiting for the backend to report the debit result.")
    ];
  }

  if (saga.state === "DEBITED") {
    return [
      created,
      debit,
      active("Credit in progress", "Account Service", "Waiting for the backend to report the credit result.")
    ];
  }

  if (saga.state === "CREDITED") {
    return [
      created,
      debit,
      credit,
      active("Ledger in progress", "Ledger Service", "Waiting for the backend to report the ledger result.")
    ];
  }

  if (saga.state === "REVERSING_CREDIT") {
    return [
      created,
      debit,
      credit,
      failed("Ledger failed", "Ledger Service", "The configured ledger operation failed."),
      active("Reversing recipient credit", "Account Service", "The Saga is currently reversing the recipient credit.")
    ];
  }

  if (saga.state === "REFUNDING_DEBIT") {
    if (saga.failStep === "CREDIT") {
      return [
        created,
        debit,
        failed("Credit failed", "Account Service", "The configured credit operation failed."),
        active("Refunding sender", "Account Service", "The Saga is currently refunding the sender.")
      ];
    }

    return [
      created,
      debit,
      credit,
      failed("Ledger failed", "Ledger Service", "The configured ledger operation failed."),
      ok("Credit reversed", "Account Service", "The recipient credit reversal succeeded."),
      active("Refunding sender", "Account Service", "The Saga is currently refunding the sender.")
    ];
  }

  return [
    created,
    active("Latest state: " + saga.state, "Orchestrator", "The backend has not exposed enough information to reconstruct additional stages.")
  ];
}

function GuidedPlayback({ saga, index, onIndexChange }: {
  saga: SagaView;
  index: number;
  onIndexChange: (index: number) => void;
}) {
  const stages = buildPlaybackStages(saga);
  const [playing, setPlaying] = useState(false);
  const current = stages[Math.min(index, stages.length - 1)];
  const isLast = index >= stages.length - 1;
  const progress = ((index + 1) / stages.length) * 100;

  useEffect(() => {
    onIndexChange(0);
    setPlaying(false);
  }, [saga.id, saga.state, onIndexChange]);

  useEffect(() => {
    if (!playing || isLast) return;

    const timer = window.setTimeout(() => {
      onIndexChange(Math.min(index + 1, stages.length - 1));
      if (index + 1 >= stages.length - 1) setPlaying(false);
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [playing, index, isLast, stages.length]);

  const toneColor =
    current.status === "success"
      ? "var(--color-teal)"
      : current.status === "failed"
        ? "var(--color-rose)"
        : "var(--color-violet)";

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">Guided execution</div>
          <div className="font-semibold mt-1">Watch the Saga unfold</div>
        </div>
        <span className="status-pill" style={{ color: "var(--color-violet)" }}>
          Stage {index + 1} / {stages.length}
        </span>
      </div>

      <div className="panel-body space-y-4">
        <div style={{ height: 5, background: "var(--color-edge)", borderRadius: 20, overflow: "hidden" }}>
          <div style={{
            height: "100%",
            width: `${progress}%`,
            background: "var(--color-violet)",
            transition: "width 400ms ease"
          }} />
        </div>

        <div style={{
          border: "1px solid var(--color-edge)",
          borderRadius: 14,
          padding: 20,
          background: "var(--color-ink)",
          minHeight: 145
        }}>
          <div className="eyebrow">Current stage · {current.service}</div>
          <div className="text-xl font-semibold mt-3" style={{ color: toneColor }}>
            {current.title}
          </div>
          <p className="text-sm mt-3 leading-relaxed" style={{ color: "var(--color-mist)" }}>
            {current.detail}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button className="view-tab" onClick={() => { onIndexChange(0); setPlaying(true); }}>
            ↺ Replay
          </button>
          <button
            className="view-tab active"
            disabled={isLast && !playing}
            onClick={() => setPlaying((value) => !value)}
          >
            {playing ? "Ⅱ Pause" : "▶ Resume"}
          </button>
          <button
            className="view-tab"
            disabled={isLast}
            onClick={() => {
              setPlaying(false);
              onIndexChange(Math.min(index + 1, stages.length - 1));
            }}
          >
            Next stage →
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          {stages.map((stage, i) => (
            <button
              key={`${stage.title}-${i}`}
              onClick={() => { setPlaying(false); onIndexChange(i); }}
              title={stage.title}
              style={{
                border: `1px solid ${i === index ? "var(--color-violet)" : "var(--color-edge)"}`,
                background: i === index ? "var(--color-panel2)" : "transparent",
                color: i < index ? "var(--color-teal)" : "var(--color-mist)",
                borderRadius: 8,
                padding: "6px 9px",
                fontSize: 10,
                cursor: "pointer"
              }}
            >
              {String(i + 1).padStart(2, "0")} · {stage.title}
            </button>
          ))}
        </div>

        <p className="text-xs leading-relaxed" style={{ color: "var(--color-mist)" }}>
          Guided playback reconstructed from the latest persisted Saga state and failure configuration.
          It is a paced explanation, not a timestamped RabbitMQ message trace.
        </p>
      </div>
    </section>
  );
}

function OrchestrationGraph({ saga, playbackIndex }: {
  saga: SagaView;
  playbackIndex: number;
}) {
  const stages = buildPlaybackStages(saga);
  const activeIndex = Math.min(playbackIndex, stages.length - 1);
  const currentStage = stages[activeIndex];

  function serviceStatus(service: string) {
    const failedIndex = stages.findIndex(
      stage => stage.service === service && stage.status === "failed"
    );

    if (failedIndex >= 0 && failedIndex <= activeIndex) return "FAILED";
    if (currentStage.service === service) return "ACTIVE";
    if (stages.slice(0, activeIndex).some(stage => stage.service === service)) {
      return "VISITED";
    }
    return "IDLE";
  }

  function nodeStyle(status: string) {
    const color =
      status === "FAILED" ? "var(--color-rose)" : status === "ACTIVE" ? "var(--color-violet)" :
      status === "VISITED" ? "var(--color-teal)" :
      "var(--color-mist)";

    return {
      border: `1px solid ${status === "IDLE" ? "var(--color-edge)" : color}`,
      background: status === "FAILED" ? "rgba(244, 63, 94, 0.10)" : status === "ACTIVE" ? "var(--color-panel2)" : "var(--color-ink)",
      borderRadius: 12,
      padding: 14,
      minWidth: 0,
      boxShadow: status === "FAILED" ? "0 0 16px rgba(244, 63, 94, 0.20)" : status === "ACTIVE" ? "0 0 16px rgba(139, 92, 246, 0.16)" : "none",
      transition: "all 300ms ease"
    } as const;
  }

  function ServiceNode({ name, role, status }: {
    name: string;
    role: string;
    status: string;
  }) {
    const color =
      status === "FAILED" ? "var(--color-rose)" : status === "ACTIVE" ? "var(--color-violet)" :
      status === "VISITED" ? "var(--color-teal)" :
      "var(--color-mist)";

    return (
      <div style={nodeStyle(status)}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-sm">{name}</span>
          <span className="text-[9px] font-semibold" style={{ color }}>{status}</span>
        </div>
        <div className="text-[10px] mt-2" style={{ color: "var(--color-mist)" }}>{role}</div>
      </div>
    );
  }

  const orchestratorStatus = serviceStatus("Orchestrator");
  const accountStatus = serviceStatus("Account Service");
  const ledgerStatus = serviceStatus("Ledger Service");

  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <div className="eyebrow">Execution visualization</div>
          <div className="font-semibold mt-1">Orchestration graph</div>
        </div>
        <span className="status-pill" style={{ color: "var(--color-violet)" }}>
          Playback · {activeIndex + 1}/{stages.length}
        </span>
      </div>

      <div className="panel-body space-y-4">
        <div className="text-xs text-center" style={{ color: "var(--color-mist)" }}>
          Current activity: <span style={{ color: "var(--color-violet)" }}>{currentStage.title}</span>
          {" · "}{currentStage.service}
        </div>

        <ServiceNode
          name="Orchestrator"
          role="Coordinates the Saga and tracks its state"
          status={orchestratorStatus}
        />

        <div className="grid grid-cols-2 gap-3">
          <div className="text-center">
            <div className="text-xl" style={{ color: "var(--color-violet)" }}>↓</div>
            <div className="text-[9px] mb-2" style={{ color: "var(--color-mist)" }}>Account operations</div>
            <ServiceNode
              name="Account Service"
              role="Debit · Credit · Reverse · Refund"
              status={accountStatus}
            />
          </div>
          <div className="text-center">
            <div className="text-xl" style={{ color: "var(--color-violet)" }}>↓</div>
            <div className="text-[9px] mb-2" style={{ color: "var(--color-mist)" }}>Ledger operation</div>
            <ServiceNode
              name="Ledger Service"
              role="Transfer record persistence"
              status={ledgerStatus}
            />
          </div>
        </div>

        <div className="rounded-xl p-3 space-y-2" style={{ border: "1px dashed var(--color-edge)" }}>
          <div className="eyebrow">Persistence infrastructure</div>
          <div className="grid grid-cols-2 gap-3 items-center">
            <div style={nodeStyle("IDLE")}>
              <div className="font-semibold text-sm">RabbitMQ</div>
              <div className="text-[10px] mt-1" style={{ color: "var(--color-mist)" }}>Message broker</div>
            </div>
            <div className="text-center">
              <div className="text-xl" style={{ color: "var(--color-violet)" }}>→</div>
              <div className="text-[9px]" style={{ color: "var(--color-mist)" }}>Observed connection</div>
            </div>
            <div style={nodeStyle("IDLE")}>
              <div className="font-semibold text-sm">PostgreSQL</div>
              <div className="text-[10px] mt-1" style={{ color: "var(--color-mist)" }}>Persistent data</div>
            </div>
          </div>
        </div>

        <p className="text-[10px] leading-relaxed" style={{ color: "var(--color-mist)" }}>
          The highlighted service follows the guided playback position. This is a frontend
          visualization reconstructed from Saga state, not a live network or message trace.
          RabbitMQ is shown separately from the Orchestrator service paths.
        </p>
      </div>
    </section>
  );
}

function Inspector(props: {
  list: SagaView[];
  selected: SagaView | null;
  selectedId: string | null;
  openSaga: (saga: SagaView, target?: View) => void;
}) {
  const saga = props.selected;

  return (
    <div className="content-grid">
      <section className="panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">Transaction records</div>
            <div className="font-semibold mt-1">Select a Saga to inspect</div>
          </div>
          <span className="mono text-xs" style={{ color: "var(--color-mist)" }}>{props.list.length} total</span>
        </div>
        <div className="panel-body">
          {props.list.length === 0 ? (
            <div className="empty-state">No Saga records available.</div>
          ) : (
            <div className="saga-list">
              {props.list.map((item) => (
                <SagaListItem key={item.id} saga={item} selected={item.id === props.selectedId} onClick={() => props.openSaga(item, "inspector")} />
              ))}
            </div>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-heading">
          <div>
            <div className="eyebrow">Record details</div>
            <div className="font-semibold mt-1">Saga inspection</div>
          </div>
          {saga && <StatusPill saga={saga} />}
        </div>
        <div className="panel-body">
          {!saga ? (
            <div className="empty-state">Choose a transaction to inspect its details.</div>
          ) : (
            <>
              <div className="eyebrow">Unique Saga identifier</div>
              <div className="mono text-xs mt-2 break-all leading-relaxed">{saga.id}</div>
              <div className="detail-list mt-5">
                <DetailRow label="Source account" value={saga.fromAccount} />
                <DetailRow label="Destination account" value={saga.toAccount} />
                <DetailRow label="Transfer amount" value={`$${money(saga.amount)}`} />
                <DetailRow label="Saga state" value={saga.state} color={statusFor(saga).color} />
                <DetailRow label="Failure injection" value={saga.failStep} />
                <DetailRow label="Last updated" value={formatDate(saga.updatedAt)} />
              </div>
              <div className="mt-5">
                <div className="eyebrow">Backend detail</div>
                <div className="mt-2 p-3 rounded-xl mono text-xs leading-relaxed break-words" style={{ background: "var(--color-ink)", color: "var(--color-mist)" }}>
                  {saga.detail || "No additional detail supplied by the backend."}
                </div>
              </div>
              <button className="view-tab active mt-5" onClick={() => props.openSaga(saga, "explorer")}>
                View execution → 
              </button>
            </>
          )}
        </div>
      </section>
    </div>
  );
}

function Metric({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="metric-card">
      <div className="eyebrow">{label}</div>
      <div className="metric-value" style={{ color }}>{value}</div>
    </div>
  );
}

function SummaryValue({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl p-3 min-w-0" style={{ background: "var(--color-ink)" }}>
      <div className="eyebrow">{label}</div>
      <div className="mono text-sm mt-2 break-words">{value}</div>
    </div>
  );
}

function DetailRow({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="detail-row">
      <span className="detail-label">{label}</span>
      <span className="detail-value mono" style={{ color: color ?? "#eef1f7" }}>{value}</span>
    </div>
  );
}

function StatusPill({ saga }: { saga: SagaView }) {
  const meta = statusFor(saga);
  return (
    <span className="status-pill" style={{ color: meta.color }}>
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: meta.color }} />
      {meta.label}
    </span>
  );
}

function SagaListItem({ saga, selected, onClick }: { saga: SagaView; selected: boolean; onClick: () => void }) {
  return (
    <button className={`saga-card text-left w-full ${selected ? "selected" : ""}`} onClick={onClick}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <span className="mono text-xs">{saga.id.slice(0, 8)}</span>
          <span className="text-xs" style={{ color: "var(--color-mist)" }}>{saga.fromAccount} → {saga.toAccount}</span>
          <span className="mono text-xs">${money(saga.amount)}</span>
        </div>
        <StatusPill saga={saga} />
      </div>
      <div className="flex justify-between gap-3 mt-3">
        <span className="eyebrow">{saga.failStep === "NONE" ? "Normal execution" : `Failure: ${saga.failStep}`}</span>
        <span className="mono text-[10px]" style={{ color: "var(--color-mist)" }}>{formatDate(saga.updatedAt)}</span>
      </div>
    </button>
  );
}

function StepCard({ number, step, status }: {
  number: number;
  step: { title: string; service: string; description: string };
  status: StepStatus;
}) {
  const appearance: Record<StepStatus, { label: string; color: string }> = {
    success: { label: "Success", color: "var(--color-teal)" },
    active: { label: "Current stage", color: "var(--color-violet)" },
    failed: { label: "Failed", color: "var(--color-rose)" },
    compensation: { label: "Compensation", color: "var(--color-amber)" },
    pending: { label: "Not reached", color: "var(--color-mist)" },
  };
  const meta = appearance[status];

  return (
    <div className={`step-item ${status}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <span className="w-8 h-8 rounded-full flex items-center justify-center mono text-xs shrink-0" style={{ background: "var(--color-panel2)", color: meta.color }}>
            {String(number).padStart(2, "0")}
          </span>
          <div className="min-w-0">
            <div className="font-semibold text-sm">{step.title}</div>
            <div className="text-xs mt-1" style={{ color: "var(--color-mist)" }}>{step.service}</div>
          </div>
        </div>
        <span className="status-pill shrink-0" style={{ color: meta.color }}>{meta.label}</span>
      </div>
      <p className="text-xs mt-3 leading-relaxed" style={{ color: "var(--color-mist)" }}>{step.description}</p>
    </div>
  );
}

function ServiceTopology() {
  const services = [
    { name: "Orchestrator", role: "Saga state and coordination", state: "Coordinates workflow", icon: "◎" },
    { name: "RabbitMQ", role: "Message broker", state: "Command and reply transport", icon: "⇄" },
    { name: "Account Service", role: "Account operations", state: "Debit, credit, compensation", icon: "◈" },
    { name: "Ledger Service", role: "Ledger persistence", state: "Transfer record", icon: "▤" },
    { name: "PostgreSQL", role: "Persistent storage", state: "Saga and account data", icon: "▦" },
  ];

  return (
    <div className="service-lanes">
      {services.map((service) => (
        <div className="service-lane" key={service.name}>
          <div className="flex items-center gap-2">
            <span className="text-lg" style={{ color: "var(--color-violet)" }}>{service.icon}</span>
            <div>
              <div className="service-lane-name">{service.name}</div>
              <div className="text-[10px]" style={{ color: "var(--color-mist)" }}>{service.role}</div>
            </div>
          </div>
          <div className="service-lane-detail">{service.state}</div>
        </div>
      ))}
      <p className="text-[10px] leading-relaxed" style={{ color: "var(--color-mist)" }}>
        Architecture roles are shown for context. Per-message delivery traces are not currently exposed by the backend.
      </p>
    </div>
  );
}

function outcomeDescription(saga: SagaView): string {
  switch (saga.state) {
    case "COMPLETED":
      return "The forward workflow reached its completed state. The Saga was persisted as completed.";
    case "COMPENSATED":
      return "The Saga reached its compensated state. The backend reports that the required recovery workflow completed.";
    case "COMPENSATION_FAILED":
      return "The compensation workflow did not complete successfully. The transaction requires attention.";
    case "FAILED":
      return "The Saga ended in a failed state. Check the failure configuration and backend detail for the reason.";
    case "REVERSING_CREDIT":
      return "The recipient credit is currently being reversed as part of compensation.";
    case "REFUNDING_DEBIT":
      return "The sender debit is currently being refunded as part of compensation.";
    case "STARTED":
    case "DEBITED":
    case "CREDITED":
      return "The Saga is still progressing through its forward execution stages.";
    default:
      return "The latest persisted Saga state is shown. Additional execution detail may not be available.";
  }
}

function ThreadMark() {
  return (
    <svg width="34" height="34" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path d="M4 14 C 4 8, 10 8, 14 14 S 24 20, 24 14" stroke="var(--color-violet)" strokeWidth="2" strokeLinecap="round" />
      <circle cx="4" cy="14" r="2.5" fill="var(--color-violet)" />
      <circle cx="24" cy="14" r="2.5" fill="var(--color-teal)" />
    </svg>
  );
}

export default App;
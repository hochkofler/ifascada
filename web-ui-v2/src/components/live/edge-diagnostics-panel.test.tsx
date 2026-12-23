import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EdgeDiagnosticsPanel } from "./edge-diagnostics-panel";
import * as edgeActions from "@/lib/edge-actions";
import * as apiClient from "@/lib/api-client";
import * as sse from "@/lib/sse";
import "../../lib/i18n";

/** El Reset reinicia un edge en planta: pide confirmacion antes de mandar nada. */
async function clickResetAndConfirm() {
  await userEvent.click(screen.getByRole("button", { name: /reset/i }));
  await userEvent.click(await screen.findByRole("button", { name: /^reiniciar$/i }));
}

describe("EdgeDiagnosticsPanel reset action", () => {
  beforeEach(() => {
    // Mock subscribeSse for all tests in this suite so they don't try to create real EventSource
    vi.spyOn(sse, "subscribeSse").mockImplementation(() => () => {});
  });

  it("shows confirmed-recovered feedback once last_seen_at actually advances after reset", async () => {
    vi.spyOn(edgeActions, "resetEdge").mockResolvedValue({
      accepted: true,
      request_id: null,
    });
    vi.spyOn(apiClient, "fetchEdgesCurrent")
      .mockResolvedValueOnce([{ last_seen_at: "2026-08-20T10:00:00Z" } as never]) // before
      .mockResolvedValueOnce([{ last_seen_at: "2026-08-20T10:00:05Z" } as never]); // after, advanced
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await clickResetAndConfirm();
    // The real implementation's first poll attempt only fires after one RESET_POLL_INTERVAL_MS
    // (2000ms) wait -- @testing-library's default waitFor timeout (1000ms) is shorter than that,
    // so it's raised here to comfortably clear one real poll interval plus test overhead. The
    // outer test timeout (3rd arg to `it`) is raised to match.
    await waitFor(() => expect(screen.getByText(/reset confirmado/i)).toBeInTheDocument(), {
      timeout: 8000,
    });
  }, 10000);

  it("shows a no-recovery-confirmed warning when accepted:true but last_seen_at never advances", async () => {
    vi.spyOn(edgeActions, "resetEdge").mockResolvedValue({
      accepted: true,
      request_id: null,
    });
    vi.spyOn(apiClient, "fetchEdgesCurrent").mockResolvedValue([
      { last_seen_at: "2026-08-20T10:00:00Z" } as never,
    ]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await clickResetAndConfirm();
    await waitFor(
      () => expect(screen.getByText(/no confirm[oó] recuperaci[oó]n/i)).toBeInTheDocument(),
      { timeout: 35000 }
    );
    // The outer test timeout (3rd arg to `it`) defaults to 5000ms, far shorter than the inner
    // waitFor's own 35000ms budget above -- raised to match so the full real 15x2000ms poll
    // schedule (Step 3) actually gets to run to its "timed-out-no-recovery" conclusion instead
    // of the whole test being killed first.
  }, 40000);

  it("shows an error state when the reset call itself fails (not just an unconfirmed recovery)", async () => {
    vi.spyOn(edgeActions, "resetEdge").mockRejectedValue(new Error("network error"));
    vi.spyOn(apiClient, "fetchEdgesCurrent").mockResolvedValue([
      { last_seen_at: "2026-08-20T10:00:00Z" } as never,
    ]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await clickResetAndConfirm();
    await waitFor(() => expect(screen.getByText(/error al enviar/i)).toBeInTheDocument());
  });

  // Regression test for the finding: the pre-reset `fetchEdgesCurrent` probe used to sit
  // outside handleReset's try block. Since it's a real network call made while diagnosing a
  // network problem, it can plausibly reject -- and when it did, that was an unhandled promise
  // rejection with no error state shown, leaving disabled={resetState === "sent"} stuck forever
  // even though resetEdge itself was never actually called.
  it("shows an error state (not a permanently stuck 'sent' state) when the pre-reset probe itself rejects", async () => {
    vi.spyOn(apiClient, "fetchEdgesCurrent").mockRejectedValue(new Error("network error"));
    // spyOn (without restoring between tests) returns the SAME persistent spy across this whole
    // describe block, so its call history accumulates from earlier tests -- clear it here so
    // "not called" below asserts on this test's click only.
    const resetEdgeSpy = vi.spyOn(edgeActions, "resetEdge");
    resetEdgeSpy.mockClear();
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await clickResetAndConfirm();
    await waitFor(() => expect(screen.getByText(/error al enviar/i)).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /reset/i })).not.toBeDisabled();
    expect(resetEdgeSpy).not.toHaveBeenCalled();
  });

  // Regression test for the finding: the POST-reset recovery poll loop used to sit outside any
  // try/catch of its own. It makes RESET_POLL_ATTEMPTS (15) real network calls in a row right
  // after commanding a reset on a network that's already having problems, so it's more likely to
  // hit a rejection than the single pre-reset probe covered above. When it did, that was an
  // unhandled promise rejection with no error state shown, leaving the reset button permanently
  // disabled (resetState stuck at "sent") and the "command sent" message displayed forever.
  it("shows an error state (not a permanently stuck 'sent' state) when the poll loop itself rejects", async () => {
    vi.spyOn(edgeActions, "resetEdge").mockResolvedValue({
      accepted: true,
      request_id: null,
    });
    vi.spyOn(apiClient, "fetchEdgesCurrent")
      .mockResolvedValueOnce([{ last_seen_at: "2026-08-20T10:00:00Z" } as never]) // pre-reset probe: succeeds
      .mockRejectedValueOnce(new Error("network error")); // first poll-loop attempt: rejects
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await clickResetAndConfirm();
    // The poll loop's first attempt only fires after one RESET_POLL_INTERVAL_MS (2000ms) wait --
    // raise waitFor's timeout (and the outer test timeout) to comfortably clear that plus overhead,
    // matching the pattern used by the confirmed-recovered test above.
    await waitFor(() => expect(screen.getByText(/error al enviar/i)).toBeInTheDocument(), {
      timeout: 8000,
    });
    expect(screen.getByRole("button", { name: /reset/i })).not.toBeDisabled();
  }, 10000);
});

describe("EdgeDiagnosticsPanel reset confirmation", () => {
  beforeEach(() => {
    vi.spyOn(sse, "subscribeSse").mockImplementation(() => () => {});
  });

  it("asks for confirmation naming the edge, and sends nothing if cancelled", async () => {
    const resetEdgeSpy = vi.spyOn(edgeActions, "resetEdge");
    resetEdgeSpy.mockClear();
    const probeSpy = vi.spyOn(apiClient, "fetchEdgesCurrent");
    probeSpy.mockClear();
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-pack-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await userEvent.click(screen.getByRole("button", { name: /reset/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("edge-pack-1");
    await userEvent.click(screen.getByRole("button", { name: /cancelar/i }));
    expect(resetEdgeSpy).not.toHaveBeenCalled();
    expect(probeSpy).not.toHaveBeenCalled();
  });
});

describe("EdgeDiagnosticsPanel telemetry section", () => {
  beforeEach(() => {
    // Mock subscribeSse for all tests in this suite so they don't try to create real EventSource
    vi.spyOn(sse, "subscribeSse").mockImplementation(() => () => {});
  });

  it("shows the selected edge's tags with value, quality, and formatted time", async () => {
    vi.spyOn(apiClient, "fetchTagsCurrent").mockResolvedValue([
      {
        tag_code: "tag_m1_t001",
        device_code: "dev-mix-1",
        edge_code: "edge-mix-1",
        site_code: "plant-a",
        ts: "2026-08-26T18:31:13.144564Z",
        value: 12.5,
        quality: { status: "Good" },
      } as never,
    ]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-mix-1" site="plant-a" open onOpenChange={() => {}} />
    );
    expect(await screen.findByText("tag_m1_t001")).toBeInTheDocument();
    expect(screen.getByText("12.5")).toBeInTheDocument();
    expect(screen.getByText("Buena")).toBeInTheDocument();
    expect(screen.getByText(/14:31/)).toBeInTheDocument(); // formatServerTime, America/La_Paz = UTC-4
  });

  it("shows the no-telemetry message when the edge has no tags", async () => {
    vi.spyOn(apiClient, "fetchTagsCurrent").mockResolvedValue([]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-mix-1" site="plant-a" open onOpenChange={() => {}} />
    );
    expect(await screen.findByText(/sin tags reportando/i)).toBeInTheDocument();
  });
});

describe("EdgeDiagnosticsPanel SSE telemetry patch", () => {
  it("subscribes to SSE scoped to the selected edge while open", async () => {
    vi.spyOn(apiClient, "fetchTagsCurrent").mockResolvedValue([]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    const subscribeSpy = vi.spyOn(sse, "subscribeSse").mockImplementation(() => () => {});
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-mix-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await waitFor(() => {
      expect(subscribeSpy).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({ edge: "edge-mix-1" })
      );
    });
  });

  it("does not subscribe to SSE when the panel is closed", () => {
    const subscribeSpy = vi.spyOn(sse, "subscribeSse").mockImplementation(() => () => {});
    // Clear the spy's call history from previous tests in this suite
    subscribeSpy.mockClear();
    render(
      <EdgeDiagnosticsPanel
        edgeCode="edge-mix-1"
        site="plant-a"
        open={false}
        onOpenChange={() => {}}
      />
    );
    expect(subscribeSpy).not.toHaveBeenCalled();
  });
});

describe("EdgeDiagnosticsPanel SSE load throttling", () => {
  it("does not call fetchTagsCurrent more than once per second even under a burst of SSE events", async () => {
    vi.useFakeTimers();
    const fetchTagsSpy = vi.spyOn(apiClient, "fetchTagsCurrent").mockResolvedValue([]);
    vi.spyOn(apiClient, "fetchEdgeEvents").mockResolvedValue([]);
    let sseHandler: (() => void) | undefined;
    vi.spyOn(sse, "subscribeSse").mockImplementation((onMessage) => {
      sseHandler = onMessage as () => void;
      return () => {};
    });
    render(
      <EdgeDiagnosticsPanel edgeCode="edge-mix-1" site="plant-a" open onOpenChange={() => {}} />
    );
    await vi.waitFor(() => expect(sseHandler).toBeTypeOf("function"));
    fetchTagsSpy.mockClear(); // clear the initial on-open load() call

    // Simulate a burst of ~25ms-apart SSE events over 3 seconds, matching the real
    // edge-sim telemetry rate this finding was based on.
    for (let elapsedMs = 0; elapsedMs < 3000; elapsedMs += 25) {
      sseHandler!();
      await vi.advanceTimersByTimeAsync(25);
    }

    // A once-per-second throttle allows at most ~3-4 SSE-triggered load() calls over
    // 3 seconds, not the ~120 a call-per-event implementation would produce. (The
    // existing 2.5s poll's own load() calls are separate and not being counted against
    // this cap -- this test's burst duration is short enough that at most 1-2 of those
    // land too, so a generous cap of 8 avoids coupling this test to poll-vs-throttle timing.)
    expect(fetchTagsSpy.mock.calls.length).toBeLessThanOrEqual(8);
    vi.useRealTimers();
  });
});

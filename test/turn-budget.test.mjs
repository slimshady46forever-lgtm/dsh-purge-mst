import test from "node:test";
import assert from "node:assert/strict";
import {
  createTurnBudget,
  createTurnCoordinator,
  turnKeyFromEvent,
  turnKeyFromStream,
} from "../lib/turn-budget.js";

test("turn budget is unique per stage, bounded, and refundable", () => {
  const budget = createTurnBudget(2);
  assert.equal(budget.limit, 2);
  assert.equal(budget.take(""), false);
  assert.equal(budget.take("retry:nudge"), true);
  assert.equal(budget.take("retry:nudge"), false, "duplicate callbacks cannot double-spend");
  assert.deepEqual(budget.snapshot(), {
    limit: 2,
    remaining: 1,
    stages: ["retry:nudge"],
  });
  assert.equal(budget.refund("retry:nudge"), true);
  assert.equal(budget.refund("retry:nudge"), false);
  assert.equal(budget.take("guard:1"), true);
  assert.equal(budget.take("retry:fiction"), true);
  assert.equal(budget.take("guard:2"), false);
  assert.deepEqual(budget.snapshot(), {
    limit: 2,
    remaining: 0,
    stages: ["guard:1", "retry:fiction"],
  });
});

test("coordinator shares one budget across retry and guard stages", () => {
  const coordinator = createTurnCoordinator({ limit: 3 });
  assert.equal(coordinator.take("session-a", "retry:nudge"), true);
  assert.equal(coordinator.take("session-a", "retry:fiction"), true);
  assert.equal(coordinator.take("session-a", "guard:1"), true);
  assert.equal(coordinator.take("session-a", "guard:2"), false);
  assert.equal(coordinator.snapshot("session-a").remaining, 0);
  assert.equal(coordinator.snapshot("session-b").remaining, 3, "turns are isolated");
  coordinator.reset("session-a");
  assert.equal(coordinator.snapshot("session-a").remaining, 3);
  assert.equal(coordinator.take("session-a", "guard:1"), true);
});

test("coordinator expires stale turns and bounds retained sessions", () => {
  let now = 10_000;
  const coordinator = createTurnCoordinator({
    limit: 1,
    ttlMs: 100,
    maxTurns: 2,
    now: () => now,
  });
  assert.equal(coordinator.take("a", "retry:nudge"), true);
  now += 10;
  assert.equal(coordinator.take("b", "retry:nudge"), true);
  now += 10;
  coordinator.snapshot("a"); // a is now most recently used
  assert.equal(coordinator.take("c", "retry:nudge"), true);
  assert.equal(coordinator.size, 2);
  assert.equal(coordinator.snapshot("b").remaining, 1, "b was evicted");
  assert.equal(coordinator.snapshot("a").remaining, 0);
  now += 101;
  assert.equal(coordinator.snapshot("a").remaining, 1, "stale turns reset");
  assert.equal(coordinator.refund("a", "retry:nudge"), false);
});

test("stream and event keys resolve the same DSH session identity", () => {
  assert.equal(turnKeyFromStream({ sessionId: "same-id" }), "same-id");
  assert.equal(turnKeyFromEvent({ session: { id: "same-id" } }), "same-id");
  assert.equal(turnKeyFromStream({ agent: { id: "agent-1" } }), "agent-1");
  assert.equal(turnKeyFromEvent({ agent: { id: "agent-1" } }), "agent-1");
  assert.equal(
    turnKeyFromStream({ sessionId: "session-1", agent: { id: "agent-1" } }),
    turnKeyFromEvent({ agent: { id: "agent-1", session: { id: "session-1" } } }),
    "the session owns the budget when the host also exposes a distinct agent ID",
  );
  assert.equal(turnKeyFromStream({}), "default");
  assert.equal(turnKeyFromEvent({}), "default");
});

test("coordinator aliases trim surrounding whitespace and blank IDs share the default bucket", () => {
  const coordinator = createTurnCoordinator({ limit: 2 });
  assert.equal(coordinator.take("  session-a\t", "retry:nudge"), true);
  assert.equal(coordinator.snapshot("session-a").remaining, 1);
  assert.equal(coordinator.snapshot("session-a\t").stages.length, 1);
  assert.equal(coordinator.take("  session-a  ", "guard:1"), true);
  assert.equal(coordinator.refund(" session-a ", "retry:nudge"), true);
  assert.deepEqual(coordinator.snapshot("session-a"), {
    limit: 2,
    remaining: 1,
    stages: ["guard:1"],
  });
  assert.equal(coordinator.take("   ", "retry:nudge"), true);
  assert.deepEqual(coordinator.snapshot("default").stages, ["retry:nudge"]);
  assert.equal(turnKeyFromStream({ sessionId: " same-id " }), "same-id");
  assert.equal(turnKeyFromEvent({ session: { id: " same-id " } }), "same-id");
});

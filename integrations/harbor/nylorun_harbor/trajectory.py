"""A run's events as Harbor's trajectory (ATIF)."""

import json

from harbor.models.trajectories import Agent, FinalMetrics, Metrics, Observation, ObservationResult, Step, ToolCall, Trajectory


def trajectory(events, instruction, model, version, run_id) -> Trajectory:
    steps = [Step(step_id=1, source="user", message=instruction, timestamp=events[0]["at"])]
    prompt = cached = completion = cost = 0
    intents, calls, results = {}, [], {}
    for event in events:
        if event["type"] == "effect.intent":
            intents[event["effectId"]] = event
            # A tool call's intent names the tool as its server does; the model may have seen a prefix.
            tool = event.get("toolName")
            if event["kind"] == "tool" and "agent" not in event:
                call = next((c for c in calls if c.function_name == tool or c.function_name.endswith(f"__{tool}")), None)
                if call:
                    calls.remove(call)
                    results[event["effectId"]] = (steps[-1], call)
        if event["type"] != "effect.outcome":
            continue
        intent, outcome = intents.get(event["effectId"], {}), event["outcome"]
        value = outcome.get("value") or {}
        if intent.get("kind") == "model" and "output" in value:
            usage = value.get("usage") or {}
            # Harbor counts what a cache read and wrote as part of the prompt.
            read = usage.get("cachedTokens") or 0
            asked = (usage.get("inputTokens") or 0) + read + (usage.get("cacheWriteTokens") or 0)
            prompt += asked
            cached += read
            completion += usage.get("outputTokens") or 0
            cost += usage.get("costUsd") or 0
            # A subagent's calls are counted, and are not steps of the agent that called it.
            if "agent" in intent:
                continue
            calls = [
                ToolCall(tool_call_id=part["id"], function_name=part["name"], arguments=part["args"])
                for part in value["output"]
                if part["type"] == "tool-call"
            ]
            steps.append(
                Step(
                    step_id=len(steps) + 1,
                    source="agent",
                    model_name=value["evidence"]["resolvedModel"],
                    timestamp=event["at"],
                    message="".join(part["text"] for part in value["output"] if part["type"] == "text"),
                    tool_calls=list(calls) or None,
                    metrics=Metrics(prompt_tokens=asked, completion_tokens=usage.get("outputTokens"), cached_tokens=read),
                )
            )
        elif event["effectId"] in results:
            step, call = results[event["effectId"]]
            output = value.get("output", outcome)
            result = ObservationResult(source_call_id=call.tool_call_id, content=output if isinstance(output, str) else json.dumps(output))
            step.observation = Observation(results=[*(step.observation.results if step.observation else []), result])
    return Trajectory(
        session_id=run_id,
        agent=Agent(name="nylorun", version=version, model_name=model),
        steps=steps,
        final_metrics=FinalMetrics(
            total_prompt_tokens=prompt, total_cached_tokens=cached, total_completion_tokens=completion, total_cost_usd=cost or None, total_steps=len(steps)
        ),
    )

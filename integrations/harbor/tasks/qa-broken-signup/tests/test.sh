#!/bin/bash
# Grades the agent's answer, which nylorun-harbor saves here.
python3 - <<'PY' > /logs/verifier/reward.txt
import json
try:
    report = json.load(open("/logs/agent/answer.txt"))
except (OSError, ValueError):
    report = {}
said = json.dumps(report.get("problems", [])).lower()
print(int(report.get("verdict") == "fail" and len(report["problems"]) > 0))
PY

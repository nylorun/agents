#!/bin/bash
mkdir -p /logs/agent
cat > /logs/agent/answer.txt <<'JSON'
{"verdict": "fail", "summary": "Tried it.", "problems": [{"title": "Joining never finishes", "steps": "Join with an address", "expected": "You are on the list.", "actual": "Joining..."}]}
JSON

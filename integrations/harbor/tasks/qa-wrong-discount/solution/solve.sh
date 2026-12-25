#!/bin/bash
mkdir -p /logs/agent
cat > /logs/agent/answer.txt <<'JSON'
{"verdict": "fail", "summary": "Tried it.", "problems": [{"title": "No discount at 3", "steps": "Order 3", "expected": "$108.00", "actual": "$120.00"}]}
JSON

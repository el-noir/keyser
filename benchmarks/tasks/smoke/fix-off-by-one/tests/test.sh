#!/bin/bash
# Writes 1 to the reward file only if every check passes.
mkdir -p /logs/verifier
if python /tests/check.py; then
  echo 1 > /logs/verifier/reward.txt
else
  echo 0 > /logs/verifier/reward.txt
fi

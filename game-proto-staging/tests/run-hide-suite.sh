#!/bin/bash
# Retry wrapper: sibling Make It Real forks run the same suite on the
# same port (8903); a run that dies with EADDRINUSE never started, so
# wait and retry until a real run completes.
cd ~/workspace/clearbloom/design5/game-proto || exit 1
for i in 1 2 3 4 5 6 7 8; do
  node tests/design1.mjs > tests/suite-make-it-real-hide-run2.log 2>&1
  if grep -q "EADDRINUSE" tests/suite-make-it-real-hide-run2.log; then
    echo "attempt $i: port busy, waiting" >> tests/suite-make-it-real-hide-runner.log
    sleep 45
    continue
  fi
  echo "attempt $i: real run finished" >> tests/suite-make-it-real-hide-runner.log
  break
done
echo "runner done" >> tests/suite-make-it-real-hide-runner.log

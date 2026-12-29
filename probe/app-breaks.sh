python3 probe/app-breaks.py
two() { for i in 1 2 3 4 5; do pnpm exec vitest run src/core/tasks/crewTranscript.firstPrompt.test.ts src/core/placed/diskVolumes.test.ts 2>&1 | sed "s/\x1b\[[0-9;]*m//g" | grep -E "FAIL|Tests  |AssertionError"; done; }
echo TWO at this version; two
git checkout -q 33b069b7260 -- src tests worker-environments && git clean -fdq src tests worker-environments
echo TWO at the base; two

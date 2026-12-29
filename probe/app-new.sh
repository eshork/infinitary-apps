set -e
V="$(git diff --name-only --diff-filter=AM 33b069b7260 HEAD | grep -E '\.test\.tsx?$' | grep -v windowsLinux | tr '\n' ' ')"
rm -f .github/workflows/tmp-probe-app.yml
for i in 1 2 3; do pnpm exec vitest run $V 2>&1 | sed "s/\x1b\[[0-9;]*m//g" | tail -60; done

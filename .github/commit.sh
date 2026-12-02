#!/usr/bin/env bash
# Commit anything new under docs/data and push it, retrying if another run pushed first.
set -e
git config user.name "snow-bot"
git config user.email "snow-bot@users.noreply.github.com"
git add docs/data
if git diff --cached --quiet; then echo "No changes"; exit 0; fi
git commit -q -m "$1 $(date -u +%Y-%m-%dT%H:%MZ)"
for i in 1 2 3; do git pull -q --rebase --autostash && git push -q && exit 0; sleep 5; done
exit 1

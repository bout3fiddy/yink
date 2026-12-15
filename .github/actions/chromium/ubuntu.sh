# Source in a single GitHub Ubuntu 24.04 step. Playwright runs apt under sudo.
# Limit it to the runner's signed Ubuntu sources and keep its regional mirror.
# An unrelated packages.microsoft.com 403 stopped shard 5 in run 49574988567.
if [[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_OS:-}" == Linux ]]; then
  for list in /etc/apt/sources.list.d/ubuntu.{sources,list} /etc/apt/sources.list; do
    [[ -s "$list" ]] || continue
    grep -Eq '^(Types:.*deb|deb )' "$list" || continue
    config=$(sudo mktemp /etc/apt/apt.conf.d/99yinkXXXXXXXX)
    trap 'sudo rm -f "$config"' EXIT
    printf 'Dir::Etc::sourcelist "%s";\nDir::Etc::sourceparts "-";\n' "$list" |
      sudo tee "$config"
    break
  done
fi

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

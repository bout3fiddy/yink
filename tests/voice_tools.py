import ast
import importlib.util
import sys
from pathlib import Path

APPLE_ONLY = {"mlx", "mlx_audio"}
OTHERS_ONLY = {"ctranslate2", "faster_whisper"}


def packages_imported(file, seen):
    seen.add(file)
    names = set()
    for node in ast.walk(ast.parse(file.read_text())):
        if isinstance(node, ast.Import):
            names |= {alias.name.split(".")[0] for alias in node.names}
        elif isinstance(node, ast.ImportFrom) and node.level == 0:
            names.add(node.module.split(".")[0])
    beside = {name: file.parent / f"{name}.py" for name in names}
    for name, path in beside.items():
        if path.exists():
            names = names - {name}
            if path not in seen:
                names |= packages_imported(path, seen)
    return names - set(sys.stdlib_module_names)


tool = Path(sys.argv[1]).resolve()
wanted = packages_imported(tool, set()) - (OTHERS_ONLY if sys.platform == "darwin" else APPLE_ONLY)
missing = sorted(name for name in wanted if importlib.util.find_spec(name) is None)
assert wanted, f"{tool.name} imports packages"
assert not missing, f"{tool.name} imports {missing}, which its package list does not bring"
print(f"{tool.name}: {', '.join(sorted(wanted))}")

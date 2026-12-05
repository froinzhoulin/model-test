"""Trusted bootstrap: load stdlib into memory, then revoke all directory handles."""
import sys
import os
import io
import json
import zipfile
import importlib.abc
import importlib.util

with open('/usr/local/lib/python315.zip', 'rb') as archive_file:
    archive_bytes = archive_file.read()
stdlib = zipfile.ZipFile(io.BytesIO(archive_bytes))
members = frozenset(stdlib.namelist())


class MemorySource(importlib.abc.SourceLoader):
    def __init__(self, member):
        self.member = member

    def get_filename(self, fullname):
        return '/stdlib/' + self.member

    def get_data(self, filename):
        member = filename.removeprefix('/stdlib/')
        if member not in members:
            raise OSError('File is not in the bundled standard library')
        return stdlib.read(member)


class MemoryFinder(importlib.abc.MetaPathFinder):
    def find_spec(self, fullname, path=None, target=None):
        stem = fullname.replace('.', '/')
        package = stem + '/__init__.py'
        member = package if package in members else stem + '.py'
        if member not in members:
            return None
        return importlib.util.spec_from_file_location(
            fullname, '/stdlib/' + member, loader=MemorySource(member),
            submodule_search_locations=['/stdlib/' + stem] if member == package else None,
        )


sys.meta_path.insert(0, MemoryFinder())
# The CLI supplies only one directory preopen. All imports above have finished;
# closing every non-stdio descriptor revokes that capability before model code.
for descriptor in range(3, 256):
    try:
        os.close(descriptor)
    except OSError:
        pass
for descriptor in range(3, 256):
    try:
        os.fstat(descriptor)
    except OSError:
        continue
    raise RuntimeError('Directory capabilities were not revoked')

payload = json.load(sys.stdin)
namespace = {}
exec(compile(payload['code'], 'solution.py', 'exec'), namespace)
result = namespace['sort_versions'](*payload['args'])
sys.stdout.write(json.dumps(result, ensure_ascii=False, allow_nan=False))

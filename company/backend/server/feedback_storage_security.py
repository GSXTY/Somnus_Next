"""Private local draft storage; no legacy feedback source or routing."""
import os
import re
from pathlib import Path

def safe_path(path):
    path=Path(path).absolute()
    for ancestor in (path,*path.parents):
        if ancestor.is_symlink() or ancestor.exists() and getattr(ancestor.stat(),'st_file_attributes',0)&0x400:
            raise ValueError('Local feedback paths cannot be linked')
    return path

def private_directory(path):
    """Protect originals before the first byte is copied into this directory."""
    path=safe_path(path);path.mkdir(parents=True,exist_ok=True)
    if os.name!='nt':path.chmod(0o700);return path
    import csv
    import ctypes
    import subprocess
    command=Path(os.environ['SystemRoot'])/'System32'/'whoami.exe'
    result=subprocess.run([str(command),'/user','/fo','csv','/nh'],capture_output=True,text=True,check=True)
    sid=next(csv.reader(result.stdout.splitlines()))[1]
    if not re.fullmatch(r'S-1-[0-9-]+',sid):raise ValueError('Cannot establish private dataset ACL')
    advapi=ctypes.WinDLL('advapi32',use_last_error=True);kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    pointer=ctypes.c_void_p()
    convert=advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW
    convert.argtypes=[ctypes.c_wchar_p,ctypes.c_uint32,ctypes.POINTER(ctypes.c_void_p),ctypes.c_void_p]
    convert.restype=ctypes.c_int
    apply=advapi.SetFileSecurityW;apply.argtypes=[ctypes.c_wchar_p,ctypes.c_uint32,ctypes.c_void_p];apply.restype=ctypes.c_int
    kernel.LocalFree.argtypes=[ctypes.c_void_p];kernel.LocalFree.restype=ctypes.c_void_p
    if not convert('D:P(A;OICI;FA;;;'+sid+')',1,ctypes.byref(pointer),None):raise OSError('Cannot establish private dataset ACL')
    try:
        if not apply(str(path),0x80000004,pointer):raise OSError('Cannot establish private dataset ACL')
    finally:kernel.LocalFree(pointer)
    return path

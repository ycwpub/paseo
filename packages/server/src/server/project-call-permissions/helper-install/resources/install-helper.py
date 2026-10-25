import hashlib
import os
import re
import secrets
import signal
import stat
import sys


TARGET_PARTS = ("usr", "local", "libexec", "paseo")
TARGET_NAME = "paseo-network-helper"
MAX_BINARY_SIZE = 16 * 1024 * 1024
DIRECTORY_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC


def validate_directory(fd):
    info = os.fstat(fd)
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise RuntimeError("安装目录必须归 root 所有且不可由组或其他用户写入")


def open_target_directory():
    fd = os.open("/", DIRECTORY_FLAGS)
    try:
        validate_directory(fd)
        for name in TARGET_PARTS:
            try:
                os.mkdir(name, 0o755, dir_fd=fd)
            except FileExistsError:
                pass
            child = os.open(name, DIRECTORY_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
            validate_directory(fd)
        return fd
    except BaseException:
        os.close(fd)
        raise


def main():
    if os.getuid() != 0 or os.geteuid() != 0:
        raise RuntimeError("安装事务必须通过 sudo 以 root 运行")
    if len(sys.argv) != 3:
        raise RuntimeError("安装事务参数无效")
    def interrupted(_signum, _frame):
        raise RuntimeError("安装已取消")
    for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
        signal.signal(signum, interrupted)
    source, digest = sys.argv[1:]
    if not os.path.isabs(source) or os.path.normpath(source) != source:
        raise RuntimeError("编译产物路径无效")
    if re.fullmatch(r"[0-9a-f]{64}", digest) is None:
        raise RuntimeError("编译产物摘要无效")

    os.umask(0o022)
    source_fd = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    directory_fd = None
    temporary_fd = None
    temporary_name = None
    try:
        source_info = os.fstat(source_fd)
        if not stat.S_ISREG(source_info.st_mode) or not 0 < source_info.st_size <= MAX_BINARY_SIZE:
            raise RuntimeError("编译产物必须为大小受限的普通文件")
        directory_fd = open_target_directory()
        try:
            existing = os.stat(TARGET_NAME, dir_fd=directory_fd, follow_symlinks=False)
        except FileNotFoundError:
            existing = None
        if existing is not None and (
            not stat.S_ISREG(existing.st_mode)
            or existing.st_uid != 0
            or existing.st_gid != 0
            or existing.st_mode & 0o022
        ):
            raise RuntimeError("现有 helper 路径不安全，拒绝替换")

        candidate_name = ".paseo-network-helper-" + secrets.token_hex(16)
        temporary_fd = os.open(
            candidate_name,
            os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC,
            0o600,
            dir_fd=directory_fd,
        )
        temporary_name = candidate_name
        # Hash exactly the bytes copied into the root-controlled inode.
        copied_hash = hashlib.sha256()
        copied_size = 0
        while True:
            chunk = os.read(source_fd, 65536)
            if not chunk:
                break
            copied_size += len(chunk)
            if copied_size > MAX_BINARY_SIZE:
                raise RuntimeError("编译产物过大")
            copied_hash.update(chunk)
            remaining = memoryview(chunk)
            while remaining:
                written = os.write(temporary_fd, remaining)
                if written <= 0:
                    raise RuntimeError("复制编译产物失败")
                remaining = remaining[written:]
        if copied_size != source_info.st_size or copied_hash.hexdigest() != digest:
            raise RuntimeError("编译产物 SHA256 校验失败")
        os.fchown(temporary_fd, 0, 0)
        os.fchmod(temporary_fd, 0o4755)
        os.fsync(temporary_fd)
        os.close(temporary_fd)
        temporary_fd = None
        os.fsync(directory_fd)
        # The rename is the final fallible mutation; earlier failures leave the old helper intact.
        os.replace(
            temporary_name, TARGET_NAME,
            src_dir_fd=directory_fd, dst_dir_fd=directory_fd,
        )
        temporary_name = None
    finally:
        if temporary_fd is not None:
            os.close(temporary_fd)
        if temporary_name is not None:
            os.unlink(temporary_name, dir_fd=directory_fd)
        if directory_fd is not None:
            os.close(directory_fd)
        os.close(source_fd)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        raise SystemExit("网络 helper 安装失败：" + str(error)) from None

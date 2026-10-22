#!/usr/bin/env python3
"""Find Git repositories recursively and pull their master branches."""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


def run_git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )


def is_git_repo(path: Path) -> bool:
    if not (path / ".git").exists():
        return False
    result = run_git(path, "rev-parse", "--is-inside-work-tree")
    return result.returncode == 0 and result.stdout.strip() == "true"


def raise_scan_error(error: OSError) -> None:
    raise error


def find_git_repositories(root: Path) -> list[Path]:
    repositories: list[Path] = []
    for current_dir, dir_names, _ in os.walk(root, onerror=raise_scan_error):
        if ".git" in dir_names:
            dir_names.remove(".git")
        dir_names.sort()
        current_path = Path(current_dir)
        if is_git_repo(current_path):
            repositories.append(current_path)
    return repositories


def command_error(result: subprocess.CompletedProcess[str]) -> str:
    return (
        result.stderr.strip()
        or result.stdout.strip()
        or f"Git exited with status {result.returncode}"
    )


def pull_master(repo: Path, remote: str) -> tuple[bool, str]:
    remote_check = run_git(repo, "remote", "get-url", remote)
    if remote_check.returncode != 0:
        return False, f"remote {remote!r} does not exist: {command_error(remote_check)}"

    fetch = run_git(repo, "fetch", remote, "master")
    if fetch.returncode != 0:
        return False, f"failed to fetch {remote}/master: {command_error(fetch)}"

    local_master = run_git(repo, "show-ref", "--verify", "--quiet", "refs/heads/master")
    if local_master.returncode == 0:
        checkout = run_git(repo, "checkout", "master")
    else:
        remote_master = run_git(
            repo, "show-ref", "--verify", "--quiet", f"refs/remotes/{remote}/master"
        )
        if remote_master.returncode != 0:
            track_master = run_git(repo, "remote", "set-branches", "--add", remote, "master")
            if track_master.returncode != 0:
                return False, f"failed to track {remote}/master: {command_error(track_master)}"
            fetch_master = run_git(repo, "fetch", remote, "master")
            if fetch_master.returncode != 0:
                return False, f"failed to fetch {remote}/master: {command_error(fetch_master)}"
        checkout = run_git(
            repo, "checkout", "-b", "master", "--track", f"{remote}/master"
        )

    if checkout.returncode != 0:
        return False, f"failed to check out master: {command_error(checkout)}"

    pull = run_git(repo, "pull", "--ff-only", remote, "master")
    if pull.returncode != 0:
        return False, f"failed to pull master: {command_error(pull)}"

    return True, pull.stdout.strip() or "master is up to date"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="递归查找 Git 仓库并拉取 master 分支。")
    parser.add_argument("directory", type=Path, help="扫描目录")
    parser.add_argument("--remote", default="origin", help="remote 名称，默认 origin")
    parser.add_argument("--json", action="store_true", help="输出 JSON 结果")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    root = args.directory.expanduser().resolve()
    summary = {
        "directory": str(root),
        "remote": args.remote,
        "total": 0,
        "succeeded": 0,
        "failed": 0,
        "repositories": [],
    }

    def input_error(message: str) -> int:
        if args.json:
            print(json.dumps({**summary, "error": message}, ensure_ascii=False))
        else:
            print(f"错误：{message}", file=sys.stderr)
        return 2

    if not root.is_dir():
        return input_error(f"目录不存在：{root}")

    try:
        repositories = find_git_repositories(root)
    except OSError as exc:
        return input_error(f"无法扫描目录，请检查 Git 和目录权限：{exc}")

    summary["total"] = len(repositories)
    if not args.json:
        if not repositories:
            print(f"未找到 Git 仓库：{root}")
            return 0
        print(f"找到 {len(repositories)} 个 Git 仓库：{root}\n", flush=True)

    for index, repo in enumerate(repositories, start=1):
        if not args.json:
            print(f"[{index}/{len(repositories)}] {repo}", flush=True)
        try:
            success, message = pull_master(repo, args.remote)
        except OSError as exc:
            success, message = False, str(exc)
        summary["repositories"].append(
            {"path": str(repo), "success": success, "message": message}
        )
        if success:
            summary["succeeded"] += 1
        else:
            summary["failed"] += 1
        if not args.json:
            status = "成功" if success else "失败"
            stream = sys.stdout if success else sys.stderr
            print(f"  {status}：{message}", file=stream, flush=True)

    if args.json:
        print(json.dumps(summary, ensure_ascii=False))
    else:
        print(
            f"\n完成：{summary['succeeded']} 个成功，{summary['failed']} 个失败，"
            f"共 {summary['total']} 个"
        )
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())

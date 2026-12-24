import os
import subprocess
import sys
import tempfile

HOST_DIRECTORY = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "host")
if HOST_DIRECTORY not in sys.path:
    sys.path.insert(0, HOST_DIRECTORY)

GIT_IDENTITY = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"]


def environment():
    return dict(os.environ, GIT_TERMINAL_PROMPT="0")


def run_git(directory, *arguments):
    finished = subprocess.run(["git", *GIT_IDENTITY, "-C", directory, *arguments], capture_output=True, text=True, check=True)
    return finished.stdout.strip()


def write(directory, name, text):
    path = os.path.join(directory, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as target:
        target.write(text)


def make_repository(parent, name, remotes=None):
    directory = os.path.join(parent, name)
    os.makedirs(directory)
    run_git(directory, "init", "--quiet", "--initial-branch=main")
    for remote, url in (remotes or {}).items():
        run_git(directory, "remote", "add", remote, url)
    return directory


def commit(directory, files, message):
    for name, text in files.items():
        write(directory, name, text)
    run_git(directory, "add", "--all")
    run_git(directory, "commit", "--quiet", "--message", message)
    return run_git(directory, "rev-parse", "HEAD")


def temporary_directory(test):
    holder = tempfile.TemporaryDirectory()
    test.addCleanup(holder.cleanup)
    return os.path.realpath(holder.name)

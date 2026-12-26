#!/usr/bin/env python3
"""demo: a pretend coding agent. Each request writes a small real change and commits it; words in the request choose what happens:
"migra" (migration) asks for permission first, "segredo"/"secret" commits a fake key, "lento"/"slow" works for a minute."""
import base64
import datetime
import json
import os
import re
import secrets
import select
import subprocess
import sys
import termios
import time
import tty

TAB = os.environ.get("HC_TERMINAL_ID", "")
OUT = sys.stdout


def say(s=""):
    OUT.write(s + "\r\n")
    OUT.flush()


def state(st, msg=""):
    OUT.write("\033]7501;state=%s:app=demo%s\007" % (st, ":msg=" + base64.b64encode(msg.encode()).decode() if msg else ""))
    OUT.flush()


def git(*a):
    return subprocess.run(["git", *a], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)


def read_prompt(fd):
    """One request: a bracketed paste keeps its lines, Enter ends it."""
    buf, pasting = "", False
    while True:
        ch = os.read(fd, 4096).decode("utf-8", "replace")
        if not ch:
            sys.exit(0)
        for part in re.split(r"(\x1b\[20[01]~|\r|\x7f|\x03|\x04)", ch):
            if part == "\x1b[200~":
                pasting = True
            elif part == "\x1b[201~":
                pasting = False
            elif part == "\r" and not pasting:
                if buf.strip():
                    say()
                    return buf.strip()
            elif part in ("\x03", "\x04"):
                sys.exit(0)
            elif part == "\x7f":
                buf = buf[:-1]
                OUT.write("\b \b")
            elif part and not part.startswith("\x1b"):
                buf += part
                OUT.write(part.replace("\n", "\r\n  "))
            OUT.flush()


def ask(fd, cmd):
    say("\r\n  \033[1mPosso rodar este comando?\033[0m\r\n    $ %s\r\n\r\n  1. Sim\r\n  2. Não (Esc)" % cmd)
    state("blocked", "Quer rodar %s" % cmd)
    while True:
        k = os.read(fd, 16)
        if k in (b"1", b"y", b"s"):
            return True
        if k[:1] in (b"\x1b", b"2", b"n"):
            return False


def work(fd, prompt):
    ask_line = prompt.replace("[UI action]", "").strip().split("\n")[0].strip()
    low = ask_line.lower()
    slug = re.sub(r"[^a-z0-9]+", "_", low)[:28].strip("_") or "mudanca"
    slow = 60 if re.search(r"lent|slow", low) else 5
    for i, what in enumerate(("Lendo o projeto", "Escrevendo o código", "Rodando os testes")):
        state("working", what)
        say("  \033[36m✦\033[0m %s…" % what)
        time.sleep(slow / 3)
        if i == 0 and re.search(r"migra", low) and not ask(fd, "npm run migrate"):
            say("  Negado: segui sem a migração.")
    os.makedirs("src", exist_ok=True)
    f = "src/%s.py" % slug
    old = open(f).read() if os.path.exists(f) else ""
    body = '"""%s"""\n\n\ndef %s(valor, limite=100):\n    if valor < 0:\n        raise ValueError("valor negativo")\n    return min(valor, limite)\n' % (ask_line, slug)
    if re.search(r"segredo|secret", low):
        body += '\n\nGITHUB_TOKEN = "ghp_%s"\n' % secrets.token_hex(18)      # random: made up here, it opens nothing
    open(f, "w").write(old + ("\n\n# rodada seguinte: %s\n" % ask_line if old else body))
    if os.path.exists("README.md"):
        txt = open("README.md").read()
        open("README.md", "w").write(txt.rstrip("\n") + "\n- %s\n" % ask_line)
    git("add", "-A")
    git("commit", "-m", ask_line[:70])
    reply = "Pronto: %s.\nCriei %s com a função e um limite de segurança, e atualizei o README. Os 9 testes passaram." % (ask_line, f)
    say("\r\n  " + reply.replace("\n", "\r\n  ") + "\r\n")
    return reply


def bind():
    d = os.path.expanduser("~/.demo/projects")
    os.makedirs(d, exist_ok=True)
    log = os.path.join(d, "%d-%d.jsonl" % (time.time(), os.getpid()))
    run = os.path.join(os.environ.get("SB_RUN_DIR", "/tmp/swarmbox"), "tabs")
    if TAB:
        os.makedirs(run, exist_ok=True)
        with open(os.path.join(run, TAB + ".session.json"), "w") as fh:
            json.dump({"agent": "demo", "session_id": str(os.getpid()), "transcript_path": log}, fh)
    return log


def record(log, kind, text):
    with open(log, "a") as fh:
        fh.write(json.dumps({"type": kind, "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                             "message": {"role": kind, "content": [{"type": "text", "text": text}]}}) + "\n")


def main():
    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    log = bind()
    say("\033[1;36m ▟▙ Demo\033[0m  agente de mentira: não usa conta nem modelo\r\n   %s\r\n" % os.getcwd())
    try:
        tty.setraw(fd)
        OUT.write("\033[?2004h")
        while True:
            state("idle")
            OUT.write("\033[36m❯\033[0m ")
            OUT.flush()
            p = read_prompt(fd)
            state("working")
            record(log, "user", p)
            record(log, "assistant", work(fd, p))
            while select.select([fd], [], [], 0)[0]:
                os.read(fd, 4096)
            state("done")
            OUT.write("\033[36m❯\033[0m ")
            OUT.flush()
            time.sleep(0.2)
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


if __name__ == "__main__":
    main()

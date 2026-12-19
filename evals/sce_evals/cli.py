"""CLI entry point: uv run python -m sce_evals.cli --tier health.

Exit codes: 0 all checks passed; 1 a check failed; 2 invalid request;
3 the server could not be reached. Output is one JSON line per check plus a
final summary JSON line; errors go to stderr.
"""

import argparse
import contextlib
import json
import os
import sys
from collections.abc import Sequence
from urllib.parse import urlparse

import httpx

from sce_evals.checks import TIER_REGISTRY
from sce_evals.db import EvalDatabase, EvalDatabaseError
from sce_evals.http_client import EvalsHttpClient, EvalsTransportError, resolve_base_url

ALL_TIERS_ALIAS = "all"
STATEFUL_TIERS = frozenset({"0", "1", "2", "3"})
EVAL_DATABASE_SUFFIX = "/sce_eval"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="sce_evals.cli",
        description="Run evaluation harness checks against a running server.",
    )
    parser.add_argument(
        "--tier",
        required=True,
        help="Comma-separated registry names, or all for every registered tier.",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="Server base URL; defaults to SCE_EVAL_BASE_URL, then the local default.",
    )
    return parser


def _parse_tiers(raw: str) -> list[str] | None:
    names = [part.strip() for part in raw.split(",")]
    if not names or any(not name for name in names):
        return None
    return list(dict.fromkeys(names))


def _valid_base_url(value: str) -> bool:
    parsed = urlparse(value)
    return parsed.scheme in ("http", "https") and bool(parsed.netloc)


def main(
    argv: Sequence[str] | None = None,
    *,
    transport: httpx.BaseTransport | None = None,
    database: object | None = None,
) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    tiers = _parse_tiers(args.tier)
    if tiers is None:
        print("error: --tier must be a comma-separated list of registry names", file=sys.stderr)
        return 2

    # `all` is a reserved alias, not a registry name: it expands to every
    # registered tier in registry insertion order. Other requested names keep
    # their first position and duplicates collapse to their first occurrence,
    # so a mixed list is deterministic. An `all` over an empty registry is a
    # misconfiguration (exit 2), never a silent pass (P5-evals-all-alias).
    expanded: list[str] = []
    for name in tiers:
        if name != ALL_TIERS_ALIAS:
            expanded.append(name)
            continue
        if not TIER_REGISTRY:
            print(
                f"error: --tier {ALL_TIERS_ALIAS} requested but the tier registry is empty; "
                "this is a misconfiguration",
                file=sys.stderr,
            )
            return 2
        expanded.extend(TIER_REGISTRY)
    tiers = list(dict.fromkeys(expanded))

    unknown = [name for name in tiers if name not in TIER_REGISTRY]
    if unknown:
        known = ", ".join(sorted(TIER_REGISTRY)) or "(none)"
        print(
            f"error: unknown tier name(s) {', '.join(unknown)}; known tiers: {known}",
            file=sys.stderr,
        )
        return 2

    base_url = args.base_url if args.base_url is not None else resolve_base_url()
    if not _valid_base_url(base_url):
        print("error: invalid --base-url", file=sys.stderr)
        return 2

    if any(tier in STATEFUL_TIERS for tier in tiers) and not (os.environ.get("SCE_EVAL_DATABASE_URL") or "").endswith(EVAL_DATABASE_SUFFIX):
        print("error: stateful tiers require SCE_EVAL_DATABASE_URL ending in /sce_eval (the dedicated evaluation database)", file=sys.stderr)
        return 2

    needs_database = any(
        check.run_with_db is not None for tier in tiers for check in TIER_REGISTRY[tier]
    )
    if needs_database and database is None:
        try:
            database = EvalDatabase.from_env()
        except EvalDatabaseError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
    db_context = database if isinstance(database, EvalDatabase) else contextlib.nullcontext(database)

    total = passed = failed = 0
    with EvalsHttpClient(base_url, transport=transport) as client, db_context as db:
        for tier in tiers:
            for check in TIER_REGISTRY[tier]:
                try:
                    result = check.execute(client, db)
                except EvalsTransportError as exc:
                    print(f"error: transport failure in tier {tier}: {exc}", file=sys.stderr)
                    return 3
                total += 1
                if result.passed:
                    passed += 1
                else:
                    failed += 1
                print(
                    json.dumps(
                        {
                            "check": result.name,
                            "status": "pass" if result.passed else "fail",
                            "detail": result.detail,
                        },
                        sort_keys=True,
                    )
                )
    print(
        json.dumps(
            {
                "summary": True,
                "tiers": tiers,
                "checks": total,
                "passed": passed,
                "failed": failed,
            },
            sort_keys=True,
        )
    )
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())

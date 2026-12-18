"""Check registry for the evaluation harness CLI.

T63 registers the single tier name health; T65/T66 add tiers 0-3.
"""

from collections.abc import Callable
from dataclasses import dataclass

from sce_evals.http_client import EvalsHttpClient


@dataclass(frozen=True)
class CheckResult:
    name: str
    passed: bool
    detail: str


@dataclass(frozen=True)
class Check:
    name: str
    run: Callable[[EvalsHttpClient], CheckResult]


def check_health(client: EvalsHttpClient) -> CheckResult:
    status_code, body = client.get_json("/health/live")
    if status_code != 200:
        return CheckResult("health", False, f"HTTP {status_code}")
    if body is None or body.get("status") != "ok":
        return CheckResult("health", False, "unexpected health body")
    return CheckResult("health", True, "HTTP 200 status ok")


TIER_REGISTRY: dict[str, tuple[Check, ...]] = {
    "health": (Check("health", check_health),),
}

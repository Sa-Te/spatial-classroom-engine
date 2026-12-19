"""Check registry for the evaluation harness CLI.

T63 registers health; T65 registers tiers 0-2; T66 adds tier 3.
"""

from collections.abc import Callable
from dataclasses import dataclass

from sce_evals.db import EvalDatabaseError
from sce_evals.http_client import EvalsHttpClient
from sce_evals.tiers.contract import run_contract_tier
from sce_evals.tiers.determinism import run_determinism_tier
from sce_evals.tiers.grounding import run_grounding_tier
from sce_evals.tiers.physics import run_physics_tier

@dataclass(frozen=True)
class CheckResult:
    name: str
    passed: bool
    detail: str

@dataclass(frozen=True)
class Check:
    name: str
    run: Callable[[EvalsHttpClient], CheckResult] | None = None
    run_with_db: Callable[[EvalsHttpClient, object], CheckResult] | None = None

    def execute(self, client: EvalsHttpClient, db: object | None = None) -> CheckResult:
        if self.run_with_db is not None:
            return self.run_with_db(client, db)
        if self.run is None:
            raise RuntimeError(f"check {self.name} has no runner")
        return self.run(client)

def check_health(client: EvalsHttpClient) -> CheckResult:
    status_code, body = client.get_json("/health/live")
    if status_code != 200:
        return CheckResult("health", False, f"HTTP {status_code}")
    if not isinstance(body, dict) or body.get("status") != "ok":
        return CheckResult("health", False, "unexpected health body")
    return CheckResult("health", True, "HTTP 200 status ok")

def _tier_check(name: str, run_tier: Callable[[EvalsHttpClient], list[str]], success: str) -> Check:
    def run(client: EvalsHttpClient) -> CheckResult:
        failures = run_tier(client)
        return CheckResult(name, not failures, success if not failures else "; ".join(failures))

    return Check(name, run)

def _db_tier_check(name: str, run_tier, success: str) -> Check:
    def run(client: EvalsHttpClient, db: object) -> CheckResult:
        try:
            failures = run_tier(client, db)
        except EvalDatabaseError as exc:
            return CheckResult(name, False, f"database error: {exc}")
        return CheckResult(name, not failures, success if not failures else "; ".join(failures))

    return Check(name, run_with_db=run)

TIER_REGISTRY: dict[str, tuple[Check, ...]] = {
    "health": (Check("health", check_health),),
    "0": (_tier_check("tier0.contract", run_contract_tier, "route-level contract responses passed"),),
    "1": (_tier_check("tier1.determinism", run_determinism_tier, "two builds canonicalised equal"),),
    "2": (_tier_check("tier2.physics", run_physics_tier, "physics and scene invariants passed"),),
    "3": (_db_tier_check("tier3.grounding", run_grounding_tier, "citation gate and ledger rows passed"),),
}

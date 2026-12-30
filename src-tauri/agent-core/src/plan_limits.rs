//! What is left of the user's plan, as the agent itself reports it (ACP
//! `quota/status`, ADR-0035).
//!
//! An agent groups what it measures into pools. The first one is the plan;
//! the others hold for part of the work only, such as one model or the
//! usage bought on top.

use serde::Serialize;
use serde_json::Value;

/// One limit, and how much of it is used up.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanLimit {
    /// The agent's name for it: "5-hour limit", "Opus weekly".
    pub label: String,
    /// 0 to 100, or more for usage beyond the limit.
    pub used_percent: f64,
    /// RFC 3339.
    pub resets_at: Option<String>,
    /// It holds whatever the model, so also for the next prompt.
    pub is_general: bool,
}

/// The limits in a quota snapshot, in the agent's own order. Whatever has no
/// share of anything to show, such as a balance, is left out.
pub fn parse_plan_limits(snapshot: &Value) -> Vec<PlanLimit> {
    let pools = snapshot.get("pools").and_then(Value::as_array);
    pools
        .into_iter()
        .flatten()
        .enumerate()
        .flat_map(|(index, pool)| limits_of(pool, index == 0))
        .collect()
}

fn limits_of(pool: &Value, is_general: bool) -> Vec<PlanLimit> {
    let meters = pool.get("meters").and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    // The plan needs no introduction. Another pool does, and with a single
    // meter in it its name says it all.
    let pool_label = text(pool, "label").filter(|_| !is_general);
    meters
        .iter()
        .filter_map(|meter| {
            let label = match (pool_label, text(meter, "label")) {
                (Some(pool), Some(meter)) if meters.len() > 1 => format!("{pool}: {meter}"),
                (Some(only), _) | (None, Some(only)) => only.to_owned(),
                (None, None) => "Limit".to_owned(),
            };
            Some(PlanLimit {
                label,
                used_percent: used_percent(meter)?,
                resets_at: text(meter, "resetsAt").map(str::to_owned),
                is_general,
            })
        })
        .collect()
}

fn used_percent(meter: &Value) -> Option<f64> {
    let number = |key| meter.get(key).and_then(Value::as_f64);
    number("usedPercent")
        .or_else(|| Some(number("used")? / number("limit")? * 100.0))
        .filter(|percent| percent.is_finite() && *percent >= 0.0)
}

fn text<'a>(from: &'a Value, key: &str) -> Option<&'a str> {
    from.get(key).and_then(Value::as_str).filter(|text| !text.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn limit(label: &str, used_percent: f64, resets_at: Option<&str>) -> PlanLimit {
        PlanLimit {
            label: label.to_owned(),
            used_percent,
            resets_at: resets_at.map(str::to_owned),
            is_general: true,
        }
    }

    fn of_part(limit: PlanLimit) -> PlanLimit {
        PlanLimit { is_general: false, ..limit }
    }

    #[test]
    fn reads_what_claude_reports() {
        // Printed by claude-agent-acp 0.120.1, with invented numbers.
        let snapshot = json!({ "pools": [
            { "poolId": "plan", "label": "Plan usage", "state": "available",
              "url": "https://claude.ai/settings/usage",
              "meters": [
                { "meterId": "five_hour", "label": "5-hour limit", "usedPercent": 38.4,
                  "window": "PT5H", "resetsAt": "2026-12-30T04:59:20.000Z" },
                { "meterId": "seven_day", "label": "Weekly limit", "usedPercent": 19,
                  "window": "P7D", "resetsAt": "2027-01-02T04:59:20.000Z" }
              ] },
            { "poolId": "seven_day_opus", "label": "Opus weekly", "state": "available",
              "meters": [
                { "meterId": "seven_day", "label": "Weekly limit", "usedPercent": 71,
                  "window": "P7D", "resetsAt": "2027-01-02T04:59:20.000Z" }
              ] },
            { "poolId": "extra_usage", "label": "Extra usage", "state": "available",
              "meters": [
                { "meterId": "monthly_cap", "label": "Monthly spend limit",
                  "usedPercent": 24.8, "used": 12.4, "limit": 50, "unit": "USD" }
              ] }
        ] });
        let week = Some("2027-01-02T04:59:20.000Z");
        assert_eq!(
            parse_plan_limits(&snapshot),
            [
                limit("5-hour limit", 38.4, Some("2026-12-30T04:59:20.000Z")),
                limit("Weekly limit", 19.0, week),
                of_part(limit("Opus weekly", 71.0, week)),
                of_part(limit("Extra usage", 24.8, None)),
            ]
        );
    }

    #[test]
    fn reads_what_codex_reports() {
        // Printed by codex-acp 2.18.0. A balance is no share of anything.
        let snapshot = json!({ "pools": [
            { "poolId": "codex", "state": "available", "meters": [
                { "meterId": "primary", "usedPercent": 65, "window": "P7D",
                  "label": "Weekly limit", "resetsAt": "2026-12-30T04:59:21.000Z" }
            ] },
            { "poolId": "credits", "label": "Credits", "state": "exhausted", "meters": [
                { "meterId": "balance", "unit": "credits", "remaining": 0, "status": "exceeded" }
            ] }
        ] });
        assert_eq!(
            parse_plan_limits(&snapshot),
            [limit("Weekly limit", 65.0, Some("2026-12-30T04:59:21.000Z"))]
        );
    }

    #[test]
    fn a_pool_with_several_meters_names_each() {
        let snapshot = json!({ "pools": [
            { "meters": [{ "usedPercent": 1 }] },
            { "label": "Spark", "meters": [
                { "label": "5h limit", "usedPercent": 2 },
                { "label": "Weekly limit", "usedPercent": 3 }
            ] }
        ] });
        assert_eq!(
            parse_plan_limits(&snapshot),
            [
                limit("Limit", 1.0, None),
                of_part(limit("Spark: 5h limit", 2.0, None)),
                of_part(limit("Spark: Weekly limit", 3.0, None)),
            ]
        );
    }

    #[test]
    fn works_out_a_share_that_is_not_given() {
        let snapshot = json!({ "pools": [{ "meters": [
            { "label": "Requests", "used": 30, "limit": 120 },
            { "label": "Nothing allowed", "used": 0, "limit": 0 },
            { "label": "Nonsense", "usedPercent": -4 }
        ] }] });
        assert_eq!(parse_plan_limits(&snapshot), [limit("Requests", 25.0, None)]);
    }

    #[test]
    fn anything_else_is_no_limit() {
        for nothing in [json!({}), json!({ "pools": [] }), json!({ "pools": [{}] }), json!(null)] {
            assert_eq!(parse_plan_limits(&nothing), []);
        }
    }
}

use crate::ShellReport;
use canopy_scheduler::{Outcome, Status};

/// Evaluate the isolated command before the caller applies configured checks.
/// Keep potentially sensitive streams local and separately named. Never alias
/// either stream as a default handoff or copy its contents into evidence.
pub(crate) fn evaluate(report: &ShellReport, finished_ms: i64) -> Outcome {
    let mut outputs = std::collections::BTreeMap::new();
    let mut invalid = false;
    for (name, bytes) in [("stdout", &report.stdout), ("stderr", &report.stderr)] {
        // Enforce the capture bound even for a constructed report.
        if bytes.len() > 64 * 1024 {
            invalid = true;
            continue;
        }
        match std::str::from_utf8(bytes) {
            Ok(text) if !text.contains('\0') => {
                outputs.insert(name.to_owned(), text.to_owned());
            }
            _ => invalid = true,
        }
    }
    // An uncertain result must not trigger a failed-task retry.
    let status = if report.cancelled {
        Status::Cancelled
    } else if report.timed_out || report.closed {
        Status::Failed
    } else if report.truncated || invalid || finished_ms < 0 {
        Status::Interrupted
    } else {
        match report.code {
            Some(0) => Status::Succeeded,
            Some(_) => Status::Failed,
            None => Status::Interrupted,
        }
    };
    let exit = report
        .code
        .map_or_else(|| "unknown".into(), |n| n.to_string());
    let evidence = vec![if report.closed {
        "Its terminal was closed".into()
    } else {
        format!(
            "shell exit={exit} status={status:?} cancelled={} timed_out={} truncated={} invalid_stream={invalid}",
            report.cancelled, report.timed_out, report.truncated
        )
    }];
    Outcome {
        finished_ms,
        status,
        outputs,
        evidence,
        artifacts: Vec::new(),
        provider_turn: None,
        checks: Default::default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn success() -> ShellReport {
        ShellReport {
            code: Some(0),
            ..Default::default()
        }
    }

    #[test]
    fn binds_streams_verbatim_only_by_name() {
        let report = ShellReport {
            stdout: b"private text\r\n".to_vec(),
            stderr: b"warning\n".to_vec(),
            ..success()
        };
        let result = evaluate(&report, 52);
        result.validate().unwrap();
        assert_eq!(result.finished_ms, 52);
        assert_eq!(result.status, Status::Succeeded);
        assert_eq!(result.outputs.len(), 2);
        assert_eq!(result.outputs["stdout"], "private text\r\n");
        assert_eq!(result.outputs["stderr"], "warning\n");
        assert!(result.checks.is_empty() && result.artifacts.is_empty());
        assert!(result.provider_turn.is_none());
        let evidence = result.evidence.join(" ");
        assert!(evidence.contains("exit=0"));
        assert!(!evidence.contains("private") && !evidence.contains("warning"));
    }

    #[test]
    fn exit_and_lifecycle_override_output_claims() {
        let mut report = ShellReport {
            stdout: b"SUCCESS".to_vec(),
            ..Default::default()
        };
        assert_eq!(evaluate(&report, 1).status, Status::Interrupted);
        report.code = Some(17);
        let failed = evaluate(&report, 1);
        assert_eq!(failed.status, Status::Failed);
        assert!(failed.evidence[0].contains("exit=17"));
        assert_eq!(failed.outputs["stdout"], "SUCCESS");
        report.code = Some(0);
        report.timed_out = true;
        assert_eq!(evaluate(&report, 1).status, Status::Failed);
        report.cancelled = true;
        assert_eq!(evaluate(&report, 1).status, Status::Cancelled);
    }

    #[test]
    fn rejects_incomplete_or_invalid_capture() {
        let mut report = success();
        assert_eq!(evaluate(&report, -1).status, Status::Interrupted);
        report.stdout = vec![b'x'; 64 * 1024];
        assert_eq!(evaluate(&report, 1).status, Status::Succeeded);
        report.truncated = true;
        assert_eq!(evaluate(&report, 1).status, Status::Interrupted);
        report.truncated = false;
        for bytes in [vec![0xff], vec![0], vec![b'x'; 64 * 1024 + 1]] {
            report.stderr = bytes;
            let result = evaluate(&report, 1);
            assert_eq!(result.status, Status::Interrupted);
            assert!(!result.outputs.contains_key("stderr"));
        }
    }
}

use serde_json::{json, Value};
use windows_sys::Win32::{
    Foundation::{GetLastError, FILETIME},
    System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::{GetCurrentProcess, GetProcessTimes},
    },
};

fn ticks(time: FILETIME) -> u64 {
    (u64::from(time.dwHighDateTime) << 32) | u64::from(time.dwLowDateTime)
}

pub(super) fn sample() -> Value {
    let cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS>() as u32;
    let mut memory = PROCESS_MEMORY_COUNTERS {
        cb,
        ..Default::default()
    };
    let [mut created, mut exited, mut kernel, mut user] = [FILETIME::default(); 4];

    // The process pseudo-handle needs no close. All output buffers are distinct locals.
    unsafe {
        let process = GetCurrentProcess();
        if K32GetProcessMemoryInfo(process, &mut memory, cb) == 0 {
            let code = GetLastError();
            return json!({"kind": "resourceError", "stage": "memory", "code": code});
        }
        if GetProcessTimes(process, &mut created, &mut exited, &mut kernel, &mut user) == 0 {
            let code = GetLastError();
            return json!({"kind": "resourceError", "stage": "cpu", "code": code});
        }
    }
    json!({
        "kind": "resource",
        "bytes": memory.WorkingSetSize,
        "cpuTicks": ticks(kernel) + ticks(user),
    })
}

# Agent Note: Electron forbids koffi's external buffers, so the folder dialog read its result differently

Status: implemented

English | [中文](2026-09-16-electron-forbids-koffi-external-buffers.zh.md)

## Problem

In the packaged Windows desktop application, choosing a folder failed with `directory picker failed: directory picker failed: win32 folder dialog worker exited before reporting a result`. The dialog opened, the user picked a directory, and the child process then died without posting its outcome.

That message has one origin — the driver's child-exit handler in [win32-dialog.ts](../../../../packages/host/directory-picker-native/src/win32-dialog.ts) — and it is the branch that means "the child reported nothing at all". Every other failure reads differently: a COM `HRESULT` becomes `win32 folder dialog failed: …`, an abort becomes `cancelled`. Neither appeared, so the child was being destroyed rather than failing.

It was. The result reader built a fixed 32 KiB `koffi.view` over the `CoTaskMemAlloc` string returned by `GetDisplayName`, then scanned for the terminator. `koffi.view` creates an **external `ArrayBuffer`** over foreign memory, which the Electron runtime refuses. It does not throw — it aborts the process with `FATAL ERROR: Error::New napi_get_last_error_info` and exit code **134**. Because the abort is a process death and not an exception, the worker's own `try`/`catch` could not see it, nothing was posted, and the driver correctly reported a silent child. Reproduced directly by running the reader under the packaged executable.

The same code is exercised by an extensive mocked-koffi suite, all of which passed throughout: a fake `koffi.view` is an ordinary function returning an ordinary buffer. The failure existed only where real koffi met the real Electron runtime, and nothing ran there.

The scan was also wrong on its own terms. It advanced two bytes at a time but tested only the low byte of each pair, so any path containing a code unit whose low byte is zero terminated early — `Ā` (U+0100) is the smallest such character. Real memory beyond the string was read as well: 32 KiB was assumed readable regardless of the allocation's actual size.

## Decision

Read the result with **`koffi.decode.string16`**, koffi's supported reader for a NUL-terminated UTF-16 string at an address. It walks to the terminator in native code and returns a copy, so no external buffer is created, no length is assumed, and the terminator test is per code unit rather than per byte.

The COM string's free moved into a `finally`. `GetDisplayName` transfers ownership, so the free is owed even when decoding throws; previously a throw between the read and the free leaked it.

## Alternatives considered

**`koffi.decode(address, 'str16')`** was rejected because it dereferences its argument as a pointer-to-pointer, which is not what an `_Out_ void **` yields. The original comment in this module recorded that correctly, and it is precisely why the fixed-window view existed at all. `decode.string16` is a different entry point that takes the address itself.

**Keeping `view` behind a runtime probe** was rejected because there is nothing to probe. The abort is unconditional under Electron and is not an exception, so no branch can observe it and recover; a probe would have to abort the process to learn the answer.

**Sizing the view from the string's real length** was rejected even though it fixes the over-read and the truncation. It keeps an external buffer, which is the part Electron forbids, so it would leave the crash exactly where it was while appearing to address the bug.

**Reading the path through a different COM call** (`SIGDN_DESKTOPABSOLUTEPARSING`, or `IShellItem::GetAttributes` plus a parsing name) was rejected as unnecessary: the ownership and lifetime story is identical, so it changes the shape of the memory without changing who allocates or frees it.

## Testing

The mocked-koffi suite gained the cases the old reader would have failed — ASCII, embedded spaces, CJK, `Ā`, a surrogate pair, and a 400-segment path — each asserting the path verbatim plus one free and both releases. A decode failure is now injectable, proving the COM string is freed and COM uninitialized when the reader throws.

Mocks alone cannot hold this line, so [`tests/decode-under-electron.e2e.ts`](../../../../packages/host/directory-picker-native/tests/decode-under-electron.e2e.ts) runs the reader out-of-process under the real Electron binary in `ELECTRON_RUN_AS_NODE` mode, requiring exact strings and exit 0, and separately asserts that the removed `view` path still aborts — the guard's whole point is that this failure is invisible in-process.

That guard exercises koffi rather than this package's call site, so it would stay green if the call site regressed. A source assertion in the bindings suite closes that gap by refusing any `view(` in the module. The two together cover both "the API we chose is safe under Electron" and "we still use it".

## Consequences

Selecting a folder returns the path on packaged Windows, including non-ASCII and astral characters that the byte scan previously truncated. Paths are no longer capped at 32 KiB by an assumed window.

The wider lesson is recorded in the package README: **any koffi API that hands JavaScript a window onto foreign memory is unusable under Electron**, and its failure mode is a process abort rather than an exception. This package's remaining FFI calls pass and return values rather than views, so nothing else needed changing — but a future binding that returns a buffer needs the Electron guard extended to it, because no in-process test will catch it.

This fix sits on top of two other defects found in the same investigation: the dialog worker was spawned without `ELECTRON_RUN_AS_NODE` (so the packaged executable relaunched itself instead of running the worker), and the worker exited in the same turn as its outcome (so `exit` raced the queued message, which the driver now reads as `close`). All three produced the identical user-visible message, which is why each fix appeared not to work until the last one landed.

import {execFile} from 'node:child_process';
import process from 'node:process';
import {readdirSync, readFileSync} from 'node:fs';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

// Parses one line of `ps -eo pid=,ppid=` output into a {pid, ppid} pair.
// Returns `undefined` for lines that do not match (headers, blanks).
export const parsePsLine = line => {
	const match = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);

	if (!match) {
		return undefined;
	}

	return {pid: Number(match[1]), ppid: Number(match[2])};
};

// Parses the contents of a Linux `/proc/<pid>/stat` file into a {pid, ppid}
// pair. The `comm` field is wrapped in parentheses and may itself contain
// spaces and parentheses, so the remaining fields are read after the last
// closing parenthesis.
export const parseProcStat = content => {
	const openParen = content.indexOf('(');
	const closeParen = content.lastIndexOf(')');

	if (openParen === -1 || closeParen === -1 || closeParen < openParen) {
		return undefined;
	}

	const pid = Number(content.slice(0, openParen).trim());
	// After `comm`, the fields are: state, ppid, pgrp, ...
	const ppid = Number(content.slice(closeParen + 1).trim().split(/\s+/)[1]);

	if (!Number.isInteger(pid) || !Number.isInteger(ppid)) {
		return undefined;
	}

	return {pid, ppid};
};

const listProcessesLinux = () => {
	const processes = [];

	for (const entry of readdirSync('/proc')) {
		if (!/^\d+$/.test(entry)) {
			continue;
		}

		try {
			const parsed = parseProcStat(readFileSync(`/proc/${entry}/stat`, 'utf8'));

			if (parsed) {
				processes.push(parsed);
			}
		} catch {
			// The process exited between listing and reading. Skip it.
		}
	}

	return processes;
};

const listProcessesViaPs = async () => {
	const {stdout} = await execFileAsync('ps', ['-eo', 'pid=,ppid='], {encoding: 'utf8'});
	return stdout.split('\n').map(line => parsePsLine(line)).filter(Boolean);
};

// Returns a snapshot of the system process table as {pid, ppid} pairs.
export const listProcesses = async () => (process.platform === 'linux' ? listProcessesLinux() : listProcessesViaPs());

// Returns `pid` itself plus every ancestor reachable through the parent
// chain. Used to make sure a tree kill can never signal the caller or the
// processes that own the caller.
export const collectAncestors = (processes, pid) => {
	const parentByPid = new Map(processes.map(({pid: childPid, ppid}) => [childPid, ppid]));
	const ancestors = new Set();
	let current = pid;

	while (current && !ancestors.has(current)) {
		ancestors.add(current);
		current = parentByPid.get(current);
	}

	return ancestors;
};

// Returns every descendant of `rootPid`, deepest first, so children are
// signalled before their parents and cannot be orphaned mid-kill. Pids in
// `protectedPids` — and their whole subtrees — are never included.
export const collectDescendants = (processes, rootPid, protectedPids = new Set()) => {
	const childrenByParent = new Map();

	for (const {pid, ppid} of processes) {
		if (!childrenByParent.has(ppid)) {
			childrenByParent.set(ppid, []);
		}

		childrenByParent.get(ppid).push(pid);
	}

	const descendants = [];
	const visited = new Set([rootPid]);

	const visit = pid => {
		for (const child of childrenByParent.get(pid) ?? []) {
			if (visited.has(child) || protectedPids.has(child)) {
				continue;
			}

			visited.add(child);
			visit(child);
			descendants.push(child);
		}
	};

	visit(rootPid);
	return descendants;
};

// Kills `rootPid` and all of its descendants, deepest first. The current
// process and its ancestors are always protected. Descendants that already
// exited are ignored, but an error signalling the root itself is thrown:
// callers rely on learning that the target did not exist. Resolves with the
// list of pids that were signalled.
export const killProcessTree = async (rootPid, {force = false} = {}) => {
	const processes = await listProcesses();
	const protectedPids = collectAncestors(processes, process.pid);
	const signal = force ? 'SIGKILL' : 'SIGTERM';
	const killed = [];

	for (const pid of collectDescendants(processes, rootPid, protectedPids)) {
		try {
			process.kill(pid, signal);
			killed.push(pid);
		} catch (error) {
			if (error.code !== 'ESRCH') {
				throw error;
			}
		}
	}

	if (!protectedPids.has(rootPid)) {
		process.kill(rootPid, signal);
		killed.push(rootPid);
	}

	return killed;
};

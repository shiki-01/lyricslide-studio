#!/usr/bin/env node
// Runs the frontend dev server and the backend API concurrently, and stops
// both when either one exits or the process receives Ctrl+C.
import { spawn } from 'node:child_process';

const children = [];

function run(name, command, args) {
	const child = spawn(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
	children.push(child);
	child.on('error', (err) => {
		console.error(
			`[${name}] failed to start '${command}': ${err.message}\n` +
				`Is '${command}' installed and on your PATH?`
		);
		stopAll();
		process.exit(1);
	});
	child.on('exit', (code) => {
		console.log(`[${name}] exited with code ${code}`);
		stopAll();
		process.exit(code ?? 0);
	});
	return child;
}

function stopAll() {
	for (const child of children) {
		if (!child.killed) child.kill('SIGTERM');
	}
}

process.on('SIGINT', () => {
	stopAll();
	process.exit(0);
});
process.on('SIGTERM', () => {
	stopAll();
	process.exit(0);
});

run('frontend', 'bun', ['--cwd=frontend', 'run', 'dev']);
run(
	'backend',
	'uv',
	['--directory', 'backend', 'run', 'uvicorn', 'lyricslide_backend.main:app', '--host', '127.0.0.1', '--port', '8765', '--workers', '1']
);

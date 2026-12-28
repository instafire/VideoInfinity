/*
 * Quiet migrations (node --test): boot server_new.js twice against the
 * same DB — once fresh (migrations run) and once with every column
 * already present (the old code logged ~38 "Migration skipped" warnings
 * on this boot). Neither boot may log "Migration skipped" or
 * "Migration failed".
 */
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'vi-migrations-'));
const DB_FILE = path.join(TMP, 'test.sqlite');

async function bootAndCollect(port) {
    const server = spawn(process.execPath, ['server_new.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), DB_FILE },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    let log = '';
    server.stdout.on('data', (d) => { log += d; });
    server.stderr.on('data', (d) => { log += d; });
    try {
        const start = Date.now();
        for (;;) {
            try {
                const res = await fetch(`http://127.0.0.1:${port}/api/projects`);
                if (res.ok) break;
            } catch (e) { /* not up yet */ }
            if (Date.now() - start > 20000) throw new Error('Server did not start');
            await new Promise((r) => setTimeout(r, 300));
        }
        // Give the init IIFE a beat to finish logging after first response.
        await new Promise((r) => setTimeout(r, 500));
        return log;
    } finally {
        server.kill('SIGKILL');
    }
}

test('boots log no "Migration skipped" noise on fresh or migrated DBs', async (t) => {
    t.after(() => fs.rmSync(TMP, { recursive: true, force: true }));
    const port = 4300 + Math.floor(Math.random() * 90);

    const firstBoot = await bootAndCollect(port);
    assert.ok(!firstBoot.includes('Migration skipped'), `fresh boot logged migration noise:\n${firstBoot}`);
    assert.ok(!firstBoot.includes('Migration failed'), `fresh boot logged a migration failure:\n${firstBoot}`);
    assert.ok(firstBoot.includes('Ready'), 'server should report ready');

    const secondBoot = await bootAndCollect(port);
    assert.ok(!secondBoot.includes('Migration skipped'), `second boot logged migration noise:\n${secondBoot}`);
    assert.ok(!secondBoot.includes('Migration failed'), `second boot logged a migration failure:\n${secondBoot}`);
});

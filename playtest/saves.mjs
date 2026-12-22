// Makes a copy of an exported save that's safe to load in a playtest.
import { readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * A save remembers what was running. With `mcp.js` among it, a copy would
 * connect to the daemon of the person who plays it, and take the place of their
 * real game. So nothing runs in the copy, and nothing starts by itself, like
 * after installing augmentations.
 *
 * @param from - An exported save, `.json.gz`
 * @param to - Where the copy goes
 * @returns How many scripts were running
 */
export function copySave(from, to) {
    const save = JSON.parse(gunzipSync(readFileSync(from)).toString());
    const servers = JSON.parse(save.data.AllServersSave);
    let stopped = 0;
    for (const { data } of Object.values(servers)) {
        stopped += data.runningScripts?.length ?? 0;
        data.runningScripts = [];
    }
    save.data.AllServersSave = JSON.stringify(servers);
    // Working on something can fill the whole page, without the menu.
    const player = JSON.parse(save.data.PlayerSave);
    player.data.currentWork = null;
    player.data.focus = false;
    // Or the game pays for all the time since the export.
    player.data.lastUpdate = Date.now();
    save.data.PlayerSave = JSON.stringify(player);
    const settings = JSON.parse(save.data.SettingsSave);
    settings.AutoexecScript = '';
    // The one for pushing files, which would connect too.
    settings.RemoteFileApiPort = 0;
    save.data.SettingsSave = JSON.stringify(settings);
    writeFileSync(to, gzipSync(JSON.stringify(save)));
    return stopped;
}

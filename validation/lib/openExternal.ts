// Opens a URL in the system's default browser. The URL is one argv entry, never interpolated into a shell line.
import { spawn } from 'node:child_process';

/** The platform's opener for `url`: Windows' URL handler (no cmd.exe, so `&` or `#` in the URL mean nothing), `open`, or `xdg-open`. */
export function openerFor(url: string, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  if (platform === 'win32') return { command: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { command: 'open', args: [url] };
  return { command: 'xdg-open', args: [url] };
}

export function openExternal(url: string): Promise<void> {
  const { command, args } = openerFor(url);
  return new Promise((resolve, reject) => {
    // The openers (xdg-open, open, rundll32) hand the URL to the browser and return, so their exit code is the outcome.
    const child = spawn(command, args, { stdio: 'ignore', shell: false });
    child.once('error', (error) => reject(new Error(`could not run ${command}: ${error.message}`)));
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${command} exited with ${code}`))));
  });
}

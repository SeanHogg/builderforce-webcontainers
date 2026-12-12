// The command table: a new command is a new entry here, never a new branch in the REPL.
import type { CommandTable } from '../dispatch';
import type { ConsoleContext } from '../context';
import { check } from './check';
import { clear } from './clear';
import { help } from './help';
import { launch } from './launch';
import { list } from './list';
import { logs } from './logs';
import { quit } from './quit';
import { rebuild } from './rebuild';
import { restart } from './restart';
import { start } from './start';
import { status } from './status';
import { stop } from './stop';
import { stopall } from './stopall';
import { trust } from './trust';
import { url } from './url';
import { open } from './open';

export const commands: CommandTable<ConsoleContext> = { list, launch, status, logs, restart, stop, start, stopall, check, rebuild, url, open, trust, help, clear, quit };

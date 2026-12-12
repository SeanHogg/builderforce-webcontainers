import type { ConsoleCommand } from '../context';

export const trust: ConsoleCommand = {
  summary: 'Trust the persistent launcher CA (current user), so a normal browser opens /launch URLs; asks y/N first',
  usage: 'trust',
  async run({ session, caTrust, confirm }) {
    const { trusted, plan } = await caTrust.status();
    if (trusted) return 'The launcher CA is already trusted.';
    if (plan.kind === 'manual') return `This platform cannot trust it with one command.\n${plan.instructions}`;
    session.print(`To trust the launcher's local CA (it can only certify localhost, *.localhost and 127.0.0.1), this runs:\n  ${plan.trust.display}`);
    if (!(await confirm('Run it?'))) return 'Not trusted: a normal browser will warn until it is.';
    const code = await caTrust.run(plan.trust);
    return code === 0 ? 'Trusted.' : `The trust command exited with ${code}.`;
  },
};

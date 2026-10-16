import { Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";

type Props = {
  open: boolean;
  onClose: () => void;
  /** The invites whose email did not go out, with the link of each. */
  links: Array<{ email: string; link: string }>;
};

/**
 * The invites exist but their emails did not go out (no email provider yet, #134, or the provider refused): the
 * Owner copies each link and sends it another way. Not drawn in #123; it follows Overlay / Dialog (Kind=Form).
 */
export function InviteLinkDialog({ open, onClose, links }: Props) {
  const [copied, setCopied] = useState<string | null>(null);

  async function copy(link: string) {
    await navigator.clipboard?.writeText(link);
    setCopied(link);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="gap-5 rounded-xl border border-border p-6 shadow-[0_6px_24px_rgb(0_0_0/0.08)] ring-0 sm:max-w-140">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg leading-6 font-semibold">Share the invite link</DialogTitle>
          <DialogDescription className="leading-[21px]">
            Each link works once, for 7 days, and only for the email it was made for.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-4">
          {links.map(({ email, link }) => (
            <li key={email} className="flex flex-col gap-1.5">
              <p className="text-[13px] leading-5">The email to {email} wasn't sent. Send this link another way.</p>
              <div className="flex gap-2">
                <Input
                  readOnly
                  value={link}
                  aria-label={`Invite link for ${email}`}
                  onFocus={(e) => e.target.select()}
                />
                <Button type="button" variant="outline" onClick={() => void copy(link)}>
                  <Copy aria-hidden />
                  {copied === link ? "Copied" : "Copy"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-4">
          <Separator />
          <DialogFooter className="m-0 flex-row rounded-none border-0 bg-transparent p-0 sm:justify-end">
            <Button type="button" onClick={onClose}>
              Done
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

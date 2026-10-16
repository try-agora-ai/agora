import { Copy, XIcon } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { DialogSurface } from "./dialog-surface.tsx";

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
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogSurface size="medium">
        <DialogHeader className="pr-8">
          <DialogTitle className="text-lg leading-6 font-semibold">Share the invite link</DialogTitle>
          <DialogDescription className="leading-[21px]">
            Each link works once, for 7 days, and only for the email it was made for.
          </DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-4">
          {links.map(({ email, link }) => (
            <InviteLink key={email} email={email} link={link} />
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
        <DialogClose asChild>
          <Button variant="ghost" size="icon-sm" className="absolute top-5 right-5">
            <XIcon />
            <span className="sr-only">Close</span>
          </Button>
        </DialogClose>
      </DialogSurface>
    </Dialog>
  );
}

/** One link with its Copy button. Without a clipboard (an address that is not HTTPS, or a refused permission) the
 * link is selected for the person to copy, instead of claiming it was copied. */
function InviteLink({ email, link }: { email: string; link: string }) {
  const field = useRef<HTMLInputElement>(null);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");

  async function copyLink() {
    try {
      if (!navigator.clipboard) throw new Error("No clipboard");
      await navigator.clipboard.writeText(link);
      setCopy("copied");
    } catch {
      setCopy("failed");
      field.current?.focus();
      field.current?.select();
    }
  }

  return (
    <li className="flex flex-col gap-1.5">
      <p className="text-[13px] leading-5">The email to {email} wasn't sent. Send this link another way.</p>
      <div className="flex gap-2">
        <Input
          ref={field}
          readOnly
          value={link}
          aria-label={`Invite link for ${email}`}
          onFocus={(e) => e.target.select()}
        />
        <Button type="button" variant="outline" onClick={() => void copyLink()}>
          <Copy aria-hidden />
          {copy === "copied" ? "Copied" : "Copy"}
        </Button>
      </div>
      {copy === "failed" && (
        <p role="alert" className="text-xs leading-[18px] text-destructive">
          Couldn't copy. The link is selected: copy it by hand.
        </p>
      )}
    </li>
  );
}

"use client";

import {
  Badge, Card, CardContent, CardHeader, CardTitle, ConfigurationEditor,
  MicrofrontendFrame, type MicrofrontendProps,
} from "@plaios/microfrontend";

interface Settings {
  outboxDirectory: string;
  inlineBytes: number;
  timeoutMs: number;
}

export default function TelegramMediaPage({ component, data, onSaveConfig }: MicrofrontendProps<Settings>) {
  return (
    <MicrofrontendFrame
      component={component}
      title="Telegram attachments"
      description="Deliver files on request in your private Telegram conversation. The agent replies separately in text."
    >
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <ConfigurationEditor component={component} onSaveConfig={onSaveConfig} />
        <Card className="self-start">
          <CardHeader>
            <div className="flex items-center justify-between gap-3">
              <CardTitle>Delivery</CardTitle>
              <Badge variant={data ? "success" : "outline"}>{data ? "Configured" : "Setup required"}</Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p>Keep the bot token and chat ID in the same environment variables as the Telegram input.</p>
            {data && (
              <dl className="space-y-3">
                <div>
                  <dt className="text-muted-foreground">Export folder</dt>
                  <dd className="break-all font-mono">{data.outboxDirectory}/</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Generated in memory</dt>
                  <dd>TXT, MD or CSV up to {data.inlineBytes / 1024} KiB</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Prepared exports</dt>
                  <dd>JPEG or PNG up to 10 MB</dd>
                  <dd>MP4, PDF, TXT, MD or CSV up to 50 MB</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Timeout</dt>
                  <dd>{data.timeoutMs / 1000} seconds</dd>
                </div>
              </dl>
            )}
          </CardContent>
        </Card>
      </div>
    </MicrofrontendFrame>
  );
}

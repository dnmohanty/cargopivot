import React, { useEffect, useState } from "react";
import ForgeReconciler, { Badge, Heading, Stack, Text } from "@forge/react";
import { invoke } from "@forge/bridge";

interface BootstrapStatus {
  app: string;
  ready: boolean;
  phase: number;
}

const App = () => {
  const [status, setStatus] = useState<BootstrapStatus | null>(null);

  useEffect(() => {
    invoke<BootstrapStatus>("getBootstrapStatus").then(setStatus);
  }, []);

  return (
    <Stack space="space.150">
      <Heading as="h3">CargoPivot Reroute Console</Heading>
      <Text>
        {status
          ? `${status.app} bootstrap active (Phase ${status.phase}).`
          : "Loading CargoPivot status..."}
      </Text>
      <Badge appearance="primary">Phase 1 Ready</Badge>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

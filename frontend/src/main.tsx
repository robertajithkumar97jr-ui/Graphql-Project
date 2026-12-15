import { Authenticator } from '@aws-amplify/ui-react';
import '@aws-amplify/ui-react/styles.css';
import { Amplify } from 'aws-amplify';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { loadConfig } from './config';
import './styles.css';

async function boot() {
  const root = createRoot(document.getElementById('root')!);
  try {
    const cfg = await loadConfig();
    Amplify.configure({
      Auth: { Cognito: { userPoolId: cfg.userPoolId, userPoolClientId: cfg.userPoolClientId } },
      API: {
        GraphQL: { endpoint: cfg.graphqlEndpoint, region: cfg.region, defaultAuthMode: 'userPool' },
      },
    });
    root.render(
      <React.StrictMode>
        <Authenticator signUpAttributes={['email']}>
          {({ signOut, user }) => <App username={user?.username ?? ''} signOut={() => signOut?.()} />}
        </Authenticator>
      </React.StrictMode>,
    );
  } catch (e) {
    root.render(<p className="error">Failed to start: {(e as Error).message}</p>);
  }
}

void boot();

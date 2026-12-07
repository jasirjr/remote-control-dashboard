import Login from './components/Login';
import Dashboard from './pages/Dashboard';
import {
  BrowserRouter as Router,
  Routes,
  Route,
  Navigate,
  useParams,
} from 'react-router-dom';


function DatabaseMessage() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <p role="alert">
        Database name is required. Open /database name.
      </p>
    </main>
  );
}

function ClientEntry() {
  const { client } = useParams<{ client: string }>();
  const token = sessionStorage.getItem('token');
  const sessionClient = sessionStorage.getItem('client');

  if (token && sessionClient === client?.toLowerCase()) {
    return <Navigate to={`/${client}/dashboard`} replace />;
  }
  return <Navigate to={`/${client}/login`} replace />;
}

function ClientLogin() {
  const { client } = useParams<{ client: string }>();
  const database = (client ?? '').trim().toLowerCase();

  if (!database || !/^[a-zA-Z0-9_]+$/.test(database)) {
    return <DatabaseMessage />;
  }

  const token = sessionStorage.getItem('token');
  const sessionClient = sessionStorage.getItem('client');

  if (token && sessionClient === database) {
    return <Navigate to={`/${database}/dashboard`} replace />;
  }

  return <Login key={database} />;
}

function ClientDashboard() {
  const { client } = useParams<{ client: string }>();
  const token = sessionStorage.getItem('token');
  const sessionClient = sessionStorage.getItem('client');

  if (!token || sessionClient !== client?.toLowerCase()) {
    return <Navigate to={`/${client}/login`} replace />;
  }
  return <Dashboard />;
}

export default function App() {
  return (
    <Router>
      <Routes>
        <Route path="/" element={<DatabaseMessage />} />
        <Route path="/:client" element={<ClientEntry />} />
        <Route path="/:client/login" element={<ClientLogin />} />
        <Route path="/:client/dashboard" element={<ClientDashboard />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Router>
  );
}

import React, { useState } from 'react';
import { Lock, User, Activity, Server, ShieldCheck, ChevronRight } from 'lucide-react';
import { motion } from 'framer-motion';
import { useParams } from 'react-router-dom';

export default function Login() {
  const { client } = useParams<{ client: string }>();
  const dbName = (client ?? '').trim().toLowerCase();

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setIsLoading(true);

    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client: dbName,
          username: username,
          password: password,
        }),
      });

      const data = await response.json();

      if (response.ok && data.success) {
        // Store token and database name in session
        sessionStorage.setItem('token', data.token);
        sessionStorage.setItem('client', data.db);
        
        // Redirect to dashboard and cleanly re-evaluate router state
        window.location.href = `/${data.db}/dashboard`;
      } else {
        setError(data.error || 'Invalid credentials.');
      }
    } catch (err) {
      console.error(err);
      setError('Unable to connect to the server.');
    } finally {
      setIsLoading(false);
    }
  };

  // Stagger variants for form elements
  const containerVariants = {
    hidden: { opacity: 0 },
    visible: {
      opacity: 1,
      transition: { staggerChildren: 0.1, delayChildren: 0.2 }
    }
  };

  const itemVariants = {
    hidden: { y: 20, opacity: 0 },
    visible: { y: 0, opacity: 1, transition: { type: 'spring' as const, stiffness: 300, damping: 24 } }
  };

  return (
    <div className="flex min-h-screen w-full bg-white dark:bg-slate-950 font-sans overflow-hidden">
      {/* Left Side: Animated Visual (Hidden on mobile) */}
      <div className="relative hidden lg:flex lg:w-1/2 bg-slate-950 overflow-hidden items-center justify-center p-12 border-r border-slate-800">
        {/* Background Grid */}
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#80808012_1px,transparent_1px),linear-gradient(to_bottom,#80808012_1px,transparent_1px)] bg-[size:24px_24px]"></div>
        
        {/* Glowing Orbs */}
        <div className="absolute top-1/4 left-1/4 w-96 h-96 bg-emerald-500/20 rounded-full blur-3xl"></div>
        <div className="absolute bottom-1/4 right-1/4 w-96 h-96 bg-teal-500/10 rounded-full blur-3xl"></div>

        {/* Animated Nodes Interface */}
        <motion.div
          initial={{ scale: 0.9, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          transition={{ duration: 1 }}
          className="relative z-10 w-full max-w-lg aspect-square"
        >
          <div className="absolute inset-0 rounded-full border border-slate-800/50 flex items-center justify-center">
            <motion.div
              animate={{ rotate: 360 }}
              transition={{ duration: 40, repeat: Infinity, ease: "linear" }}
              className="w-[80%] h-[80%] rounded-full border border-dashed border-emerald-500/30 flex items-center justify-center"
            >
              <motion.div
                animate={{ rotate: -360 }}
                transition={{ duration: 25, repeat: Infinity, ease: "linear" }}
                className="w-[60%] h-[60%] rounded-full border border-emerald-500/20 flex items-center justify-center relative"
              >
                 <div className="absolute top-0 -mt-1.5 w-3 h-3 bg-emerald-400 rounded-full shadow-[0_0_15px_#34d399]"></div>
                 <div className="absolute bottom-0 -mb-1 w-2 h-2 bg-emerald-500/50 rounded-full"></div>
                 <div className="absolute left-0 -ml-1 w-2 h-2 bg-emerald-500/50 rounded-full"></div>
                 <div className="absolute right-0 -mr-1 w-2 h-2 bg-emerald-500/50 rounded-full"></div>
              </motion.div>
            </motion.div>
          </div>

          {/* Central Hub */}
          <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-slate-900 border border-emerald-500/50 p-6 rounded-2xl shadow-[0_0_30px_rgba(16,185,129,0.15)] flex flex-col items-center">
            <div className="relative">
              <Server className="w-10 h-10 text-emerald-400 mb-2 relative z-10" />
              <motion.div
                animate={{ scale: [1, 1.5, 1], opacity: [0.5, 0, 0.5] }}
                transition={{ duration: 2, repeat: Infinity }}
                className="absolute inset-0 bg-emerald-400 rounded-full blur-md"
              ></motion.div>
            </div>
            <div className="text-emerald-400 font-bold tracking-widest text-xs uppercase mt-2">Core Node</div>
            <div className="text-slate-400 text-[10px] uppercase mt-1">Status: Optimal</div>
          </div>
        </motion.div>

        {/* Brand Overlay */}
        <div className="absolute bottom-12 left-12 right-12 flex justify-between items-end">
          <div>
            <h2 className="text-3xl font-bold text-white tracking-tight mb-2">Remote<br/>Control Matrix</h2>
            <p className="text-slate-400 text-sm max-w-xs">Securely connect to your datalogger network and control global industrial nodes.</p>
          </div>
          <div className="flex gap-4">
            <div className="flex flex-col items-end">
              <span className="text-emerald-400 font-bold text-xl">24/7</span>
              <span className="text-slate-500 text-[10px] uppercase tracking-widest">Uptime</span>
            </div>
            <div className="w-px h-10 bg-slate-800"></div>
            <div className="flex flex-col items-end">
              <span className="text-white font-bold text-xl">99.9%</span>
              <span className="text-slate-500 text-[10px] uppercase tracking-widest">Reliability</span>
            </div>
          </div>
        </div>
      </div>

      {/* Right Side: Login Form (Full width on mobile) */}
      <div className="flex-1 flex flex-col justify-center px-6 py-12 sm:px-12 lg:px-24 xl:px-32 relative bg-slate-50 dark:bg-slate-950">
        {/* Mobile Background Elements */}
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-emerald-500/10 via-transparent to-transparent lg:hidden pointer-events-none"></div>
        
        <motion.div
          variants={containerVariants}
          initial="hidden"
          animate="visible"
          className="w-full max-w-md mx-auto relative z-10"
        >
          {/* Header */}
          <motion.div variants={itemVariants} className="mb-10">
            <div className="w-12 h-12 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 rounded-xl flex items-center justify-center mb-6 shadow-sm border border-emerald-200 dark:border-emerald-800/50">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <h1 className="text-3xl sm:text-4xl font-bold text-slate-900 dark:text-white tracking-tight mb-2">
              Access Portal
            </h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              Enter your credentials to securely access the remote control dashboard for <span className="font-bold text-emerald-500 uppercase">{dbName}</span>.
            </p>
          </motion.div>

          {/* Form */}
          <motion.form variants={itemVariants} onSubmit={handleLogin} className="space-y-6">
            {error && (
              <motion.div
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="p-4 bg-red-50 dark:bg-red-900/10 border border-red-100 dark:border-red-900/50 rounded-xl text-sm text-red-600 dark:text-red-400 font-medium flex items-center gap-3 shadow-sm"
              >
                <div className="w-1.5 h-1.5 rounded-full bg-red-500"></div>
                {error}
              </motion.div>
            )}

            <div className="space-y-4">
              <motion.div variants={itemVariants} className="group">
                <label className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest mb-2 block">
                  Operator ID
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none transition-colors group-focus-within:text-emerald-500 text-slate-400">
                    <User className="h-5 w-5" />
                  </div>
                  <input
                    type="text"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    className="w-full pl-12 pr-4 py-3.5 bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded-xl text-sm text-slate-900 dark:text-white shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 dark:focus:ring-emerald-500/20 dark:focus:border-emerald-500 transition-all placeholder:text-slate-400"
                    placeholder="Enter Operator ID"
                    required
                  />
                </div>
              </motion.div>

              <motion.div variants={itemVariants} className="group">
                <div className="mb-2">
                  <label className="text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-widest block">
                    Security Key
                  </label>
                </div>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none transition-colors group-focus-within:text-emerald-500 text-slate-400">
                    <Lock className="h-5 w-5" />
                  </div>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full pl-12 pr-4 py-3.5 bg-white dark:bg-slate-900/50 border border-slate-200 dark:border-slate-800 rounded-xl text-sm text-slate-900 dark:text-white shadow-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 dark:focus:ring-emerald-500/20 dark:focus:border-emerald-500 transition-all placeholder:text-slate-400"
                    placeholder="••••••••"
                    required
                  />
                </div>
              </motion.div>
            </div>

            <motion.div variants={itemVariants}>
              <button
                type="submit"
                disabled={isLoading}
                className="w-full py-4 px-6 bg-slate-900 hover:bg-slate-800 dark:bg-emerald-500 dark:hover:bg-emerald-400 text-white dark:text-emerald-950 font-bold text-sm rounded-xl shadow-lg shadow-slate-900/20 dark:shadow-emerald-500/20 transition-all focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-900 dark:focus:ring-emerald-500 dark:focus:ring-offset-slate-950 disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-between group overflow-hidden relative"
              >
                <span className="relative z-10 flex items-center gap-2">
                  {isLoading ? 'Authenticating...' : 'Initialize Connection'}
                </span>
                <span className="relative z-10 bg-white/20 p-1.5 rounded-lg flex items-center justify-center">
                  {isLoading ? (
                    <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  ) : (
                    <ChevronRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
                  )}
                </span>
                {/* Hover effect background */}
                <div className="absolute inset-0 bg-white/10 translate-y-full group-hover:translate-y-0 transition-transform duration-300 ease-out"></div>
              </button>
            </motion.div>
          </motion.form>

          {/* Footer info */}
          <motion.div variants={itemVariants} className="mt-8 pt-8 border-t border-slate-200 dark:border-slate-800/50">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-emerald-500 animate-pulse" />
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">System Online</span>
              </div>
            </div>
          </motion.div>
        </motion.div>
      </div>
    </div>
  );
}

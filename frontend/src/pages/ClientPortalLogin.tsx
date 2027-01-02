import React, { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Mail, ArrowLeft } from "lucide-react";
import axios from "axios";

/**
 * Customer accounts have closed: each booking has its own private link.
 * This page, at the old sign-in address, sends those links again.
 */
export function ClientPortalLogin() {
  const { identifier } = useParams();
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim()) return;
    setLoading(true);
    const baseUrl = import.meta.env.VITE_API_URL || "http://localhost:8000/api";
    try {
      const res = await axios.post(
        `${baseUrl}/public/organizations/${identifier}/resend-link/`,
        { email: email.trim() },
      );
      setMessage(res.data.message);
    } catch {
      setMessage("We couldn't send it just now. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="light-surface min-h-screen bg-gray-50 flex flex-col justify-center py-12 px-4 font-sans">
      <div className="mx-auto w-full max-w-md bg-white py-8 px-6 shadow-sm rounded-2xl border border-gray-100">
        <div className="flex justify-center">
          <div className="w-12 h-12 rounded-full bg-gray-900 flex items-center justify-center">
            <Mail className="w-6 h-6 text-white" />
          </div>
        </div>
        <h2 className="mt-4 text-center text-2xl font-bold text-gray-900">
          Find your booking
        </h2>
        <p className="mt-2 text-center text-sm text-gray-600">
          There's no sign-in any more. Each booking has its own private link.
          Enter the email you booked with and we'll send your links again.
        </p>

        {message ? (
          <p className="mt-6 p-4 rounded-xl bg-emerald-50 text-emerald-800 text-sm text-center">
            {message}
          </p>
        ) : (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-4 py-3 border border-gray-300 rounded-xl outline-none focus:border-gray-900"
            />
            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-xl bg-gray-900 text-white font-bold disabled:opacity-50"
            >
              {loading ? "Sending…" : "Send my booking links"}
            </button>
          </form>
        )}

        <Link
          to={`/public/store/${identifier}`}
          className="mt-6 flex items-center justify-center gap-1 text-sm font-medium text-gray-600 hover:text-gray-900"
        >
          <ArrowLeft className="w-4 h-4" /> Back to the store
        </Link>
      </div>
    </div>
  );
}

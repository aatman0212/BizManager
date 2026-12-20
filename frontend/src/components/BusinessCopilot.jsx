import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarChart3, Send, ArrowRight, Loader2, Search } from 'lucide-react';
import api from '../api';

const QUICK_PROMPTS = [
  'Which products will stock out soon?',
  'Top profit margin products?',
  'Who owes pending balances?',
  'Summarize my profit & expenses'
];

export default function BusinessCopilot({ title = 'Business Insights' }) {
  const navigate = useNavigate();
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState('');
  const [history, setHistory] = useState([]);

  const askQuestion = async (textToAsk) => {
    const q = (textToAsk !== undefined ? textToAsk : question).trim();
    if (!q || asking) return;

    setAsking(true);
    setError('');
    if (textToAsk === undefined) setQuestion('');

    try {
      const res = await api.post('/copilot/ask', { question: q });
      setHistory((prev) => [res.data, ...prev].slice(0, 5));
    } catch (err) {
      setError(err.response?.data?.message || 'Could not query Business Copilot.');
    } finally {
      setAsking(false);
    }
  };

  const badgeToneClass = (tone) => {
    if (tone === 'danger') return 'badge-danger';
    if (tone === 'warning') return 'badge-warning';
    if (tone === 'success') return 'badge-success';
    return 'badge-info';
  };

  return (
    <div className="dashboard-section-card mt-4" style={{ border: '1px solid var(--border)' }}>
      <div className="dashboard-section-header" style={{ marginBottom: 12 }}>
        <div className="flex-align-gap">
          <div style={{
            width: 34,
            height: 34,
            borderRadius: 8,
            background: 'var(--primary-light)',
            border: '1px solid var(--primary-border)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--primary)'
          }}>
            <BarChart3 size={18} />
          </div>
          <div>
            <h3 style={{ margin: 0 }}>{title}</h3>
            <span className="small-text muted">Query live sales, inventory velocity, margins, and dues</span>
          </div>
        </div>
        <span className="badge badge-info">Live Data</span>
      </div>

      {/* Quick Prompt Chips */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {QUICK_PROMPTS.map((p) => (
          <button
            key={p}
            type="button"
            className="btn btn-small btn-outline"
            style={{ background: '#fff', fontSize: '0.78rem' }}
            disabled={asking}
            onClick={() => askQuestion(p)}
          >
            <Search size={12} /> {p}
          </button>
        ))}
      </div>

      {/* Prompt Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          askQuestion();
        }}
        style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}
      >
        <input
          type="text"
          className="form-control"
          placeholder="Ask about low stock, top margin products, expenses, or overdue balances..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          style={{ flex: '1 1 180px', minWidth: 0, background: '#fff' }}
        />
        <button type="submit" className="btn btn-primary" disabled={asking || !question.trim()}>
          {asking ? <Loader2 size={15} className="spin" /> : <Send size={15} />}
          <span>{asking ? 'Analyzing...' : 'Run Query'}</span>
        </button>
      </form>

      {error && <div className="alert alert-error mt-3">{error}</div>}

      {/* Latest Responses */}
      {history.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 14 }}>
          {history.map((item, idx) => (
            <div
              key={`${item.generatedAt}-${idx}`}
              style={{
                background: '#fff',
                border: '1px solid #e2e8f0',
                borderRadius: 12,
                padding: 14
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <strong style={{ color: '#1e293b', fontSize: '0.9rem' }}>Q: {item.question}</strong>
                <span className="muted" style={{ fontSize: '0.72rem' }}>{item.poweredBy}</span>
              </div>

              <p style={{ margin: '0 0 10px 0', color: '#334155', lineHeight: 1.5 }}>{item.answer}</p>

              {item.highlights && item.highlights.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: item.table || item.actions?.length ? 10 : 0 }}>
                  {item.highlights.map((h) => (
                    <span key={h.label} className={`badge ${badgeToneClass(h.tone)}`} style={{ padding: '5px 10px', fontSize: '0.78rem' }}>
                      {h.label}: <strong style={{ marginLeft: 4 }}>{h.value}</strong>
                    </span>
                  ))}
                </div>
              )}

              {item.table && item.table.rows?.length > 0 && (
                <div className="table-responsive mt-2 mb-2">
                  <table className="data-table compact-table">
                    <thead>
                      <tr>
                        {item.table.columns.map((col) => (
                          <th key={col}>{col}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {item.table.rows.map((row, rIdx) => (
                        <tr key={rIdx}>
                          {row.map((cell, cIdx) => (
                            <td key={cIdx}>{cIdx === 0 ? <strong>{cell}</strong> : cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {item.actions && item.actions.length > 0 && (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                  {item.actions.map((act) => (
                    <button
                      key={act.label}
                      type="button"
                      className="btn btn-small btn-secondary"
                      onClick={() => navigate(act.path, act.state ? { state: act.state } : undefined)}
                    >
                      {act.label} <ArrowRight size={12} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

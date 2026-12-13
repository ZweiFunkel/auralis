import { Component } from "react";

export class ErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.error("UI crash:", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, color: "#f3f3f7", background: "#0b0b10", fontFamily: "system-ui, sans-serif" }}>
        <div style={{ maxWidth: 520, textAlign: "center" }}>
          <h1 style={{ fontSize: 24 }}>Etwas ist schiefgelaufen / Something went wrong</h1>
          <p style={{ color: "#9a9aaa", wordBreak: "break-word" }}>{String(this.state.error?.message || this.state.error)}</p>
          <button style={{ padding: "10px 20px", borderRadius: 999, border: 0, background: "#8b6cff", color: "#fff", fontWeight: 700, cursor: "pointer" }} onClick={() => { location.href = "/"; }}>Neu laden / Reload</button>
        </div>
      </div>
    );
  }
}

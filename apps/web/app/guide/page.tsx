import Link from "next/link";
import { Fragment } from "react";
import { GUIDE_FAQS, GUIDE_GLOSSARY, GUIDE_STEPS } from "../../lib/guide-content";
import { homeCrumb } from "../../lib/nav";
import { apiGet, type Me } from "../../lib/server-api";
import { PageHeader } from "../components/ui";

export const dynamic = "force-dynamic";

export default async function GuidePage() {
  const me = await apiGet<Me>("/auth/me");

  return (
    <div className="stack">
      <PageHeader
        breadcrumbs={[...homeCrumb(me), { label: "Hướng dẫn sử dụng" }]}
        title="Hướng dẫn sử dụng"
        subtitle={`Quy trình ${GUIDE_STEPS.length} bước để bắt đầu giao việc cho agent, giải thích thuật ngữ và câu hỏi thường gặp.`}
        actions={
          <Link href="/dashboard" className="btn btn-secondary btn-sm">
            Về Tổng quan
          </Link>
        }
      />

      <section
        className="card stack-sm"
        aria-labelledby="guide-steps-heading"
        data-testid="guide-steps"
      >
        <h2 id="guide-steps-heading">Quy trình {GUIDE_STEPS.length} bước</h2>
        <p className="muted">
          Đi theo thứ tự bên dưới để chuẩn bị dự án, agent, worker và giao task đầu tiên.
        </p>
        <ol className="todo-list">
          {GUIDE_STEPS.map((step) => (
            <li
              key={step.id}
              className="todo-item"
              data-testid={`guide-step-${step.order}`}
            >
              <div className="stack-sm">
                <strong>
                  {step.order}. {step.title}
                </strong>
                <p className="todo-meta">{step.action}</p>
                <p className="muted todo-meta">Vì sao: {step.why}</p>
              </div>
              <Link
                href={step.href}
                className="btn btn-secondary btn-sm"
                data-testid={`guide-step-${step.order}-link`}
              >
                {step.actionLabel}
              </Link>
            </li>
          ))}
        </ol>
      </section>

      <section
        className="card stack-sm"
        aria-labelledby="guide-glossary-heading"
        data-testid="guide-glossary"
      >
        <h2 id="guide-glossary-heading">Thuật ngữ</h2>
        <dl className="detail-dl">
          {GUIDE_GLOSSARY.map((item) => (
            <Fragment key={item.term}>
              <dt>
                <strong>{item.term}</strong>
              </dt>
              <dd className="muted">{item.definition}</dd>
            </Fragment>
          ))}
        </dl>
      </section>

      <section
        className="card stack-sm"
        aria-labelledby="guide-faq-heading"
        data-testid="guide-faq"
      >
        <h2 id="guide-faq-heading">Câu hỏi thường gặp</h2>
        <div className="stack-sm">
          {GUIDE_FAQS.map((faq) => (
            <details
              key={faq.id}
              className="card-subtle stack-sm"
              data-testid={`guide-faq-${faq.id}`}
            >
              <summary>
                <strong>{faq.question}</strong>
              </summary>
              <p className="muted">{faq.answer}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
}

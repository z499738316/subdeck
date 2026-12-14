/** 3 格 ICMP 探测条：收到 success、丢失 danger、未执行空轨道；aria-hidden。 */
export function HostProbeBar({ received, lost }: { received: number; lost: number }) {
  return (
    <span
      aria-hidden
      data-testid="host-probe-bar"
      data-received={received}
      data-lost={lost}
      className="host-probe-bar"
    >
      {Array.from({ length: 3 }, (_, index) => {
        const result = index < received ? 'received' : index < received + lost ? 'lost' : 'empty';
        return <i key={index} data-result={result} className="host-probe-block" />;
      })}
    </span>
  );
}

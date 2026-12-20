export function ProductCard({ product }: { product: { name: string; price: number } }) {
  return <div><h3>{product.name}</h3><span>{(product.price / 100).toFixed(2)}</span></div>;
}

import type { Metadata } from 'next';
import CartPage from '../../components/CartPage';

export const metadata: Metadata = {
  title: 'Cart',
  description: 'Review your selected products and proceed to checkout.',
  robots: {
    index: false,
    follow: false,
  },
};

export default function Cart() {
  return <CartPage />;
}

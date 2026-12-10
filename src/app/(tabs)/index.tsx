import React from 'react';
import Markets from '../../Markets';
import { useOpenStock } from '../../layout';

export default function MarketsRoute() {
  const openStock = useOpenStock();
  return <Markets onOpen={openStock} />;
}

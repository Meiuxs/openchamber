import React from 'react';
import {
  ForkSourceControlAccountList,
  type SourceControlAccountListProps,
} from './fork/SourceControlAccountListFork';

export const SourceControlAccountList: React.FC<SourceControlAccountListProps> = (props) => (
  <ForkSourceControlAccountList {...props} />
);

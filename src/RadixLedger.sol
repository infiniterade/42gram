// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity 0.8.30;
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice Canonical compressed binary radix tree of fixed-point entitlements.
/// @dev ALL amounts are raw subunits; the Anchor uses 2^128 per token wei.
///      Branches are most significant differing bits of stable account keys,
///      never insertion positions. Identical keys, balances and operation history
///      produce the same allocation regardless of initial registration order.
///      Zero leaves receive no rewards; unary nonzero splits are exact.
///      Each split floors left and assigns the raw-subunit remainder right:
///      an explicit finite precision policy, not exact rational arithmetic.
///      Pending allocation is pushed before point updates or insertion.
///      Complexity O(radix depth), bounded by the 256 bits of an account key.
library RadixLedger {
    uint16 private constant LEAF = 256;
    struct Node {
        uint256 total;
        bytes32 key; // Representative descendant; exact account key at leaf.
        uint256 left;
        uint256 right;
        uint16 bit; // Branch 0..255 descending along paths; 256 means leaf.
    }
    struct State {
        mapping(uint256 => Node) nodes;
        mapping(bytes32 => uint256) leafIds;
        uint256 root;
        uint256 lastNode;
        uint256 count;
    }
    error InvalidTreeState();
    error InsufficientBalance();
    error NoDistributionRecipients();
    function total(State storage self) internal view returns(uint256) {
        return self.nodes[self.root].total;
    }
    function balanceOf(State storage self, bytes32 key) internal view returns(uint256 value) {
        if(self.leafIds[key]==0) return 0;
        uint256 id=self.root; value=self.nodes[id].total;
        while(self.nodes[id].bit!=LEAF) {
            Node storage n=self.nodes[id];
            (uint256 left,uint256 right)=_split(value,self.nodes[n.left].total,self.nodes[n.right].total);
            if(((uint256(key)>>n.bit)&1)==0) { id=n.left; value=left; }
            else { id=n.right; value=right; }
        }
        if(self.nodes[id].key!=key) revert InvalidTreeState();
    }
    function set(State storage self,bytes32 key,uint256 value) internal {
        if(self.leafIds[key]==0 && value==0) return;
        if(self.root==0) { self.root=_leaf(self,key,value); return; }
        uint256[257] memory path;
        uint256 used;
        uint256 id=self.root;
        while(true) {
            Node storage n=self.nodes[id];
            uint256 diff=uint256(key ^ n.key);
            uint16 newBit=uint16(Math.log2(diff));
            if(diff!=0 && (n.bit==LEAF || newBit>n.bit)) {
                // Insert above a subtree whose pending total is current; preserve
                // its internal proportions, including allocations not yet pushed.
                uint256 fresh=_leaf(self,key,value);
                uint256 parent=++self.lastNode;
                bool goesRight=((uint256(key)>>newBit)&1)!=0;
                self.nodes[parent]=Node({total:n.total+value,key:n.key,
                    left:goesRight?id:fresh,right:goesRight?fresh:id,bit:newBit});
                if(used==0) self.root=parent;
                else {
                    Node storage above=self.nodes[path[used-1]];
                    if(above.left==id) above.left=parent;
                    else if(above.right==id) above.right=parent;
                    else revert InvalidTreeState();
                }
                break;
            }
            if(n.bit==LEAF) {
                if(n.key!=key) revert InvalidTreeState();
                n.total=value; break;
            }
            _push(self,id);
            path[used++]=id;
            id=((uint256(key)>>n.bit)&1)==0?n.left:n.right;
        }
        while(used>0) {
            Node storage n=self.nodes[path[--used]];
            n.total=self.nodes[n.left].total+self.nodes[n.right].total;
        }
    }
    function increase(State storage self,bytes32 key,uint256 amount) internal {
        if(amount!=0) set(self,key,balanceOf(self,key)+amount);
    }
    function decrease(State storage self,bytes32 key,uint256 amount) internal {
        if(amount==0) return;
        uint256 old=balanceOf(self,key);
        if(amount>old) revert InsufficientBalance();
        set(self,key,old-amount);
    }
    function distribute(State storage self,uint256 amount) internal {
        if(amount==0) return;
        uint256 previous=total(self);
        if(previous==0) revert NoDistributionRecipients();
        self.nodes[self.root].total=previous+amount;
    }
    function _leaf(State storage self,bytes32 key,uint256 value) private returns(uint256 id) {
        if(self.leafIds[key]!=0) revert InvalidTreeState();
        id=++self.lastNode;
        self.nodes[id]=Node({total:value,key:key,left:0,right:0,bit:LEAF});
        self.leafIds[key]=id; ++self.count;
    }
    function _push(State storage self,uint256 id) private {
        Node storage n=self.nodes[id];
        uint256 oldLeft=self.nodes[n.left].total;
        uint256 oldRight=self.nodes[n.right].total;
        (uint256 left,uint256 right)=_split(n.total,oldLeft,oldRight);
        if(left!=oldLeft) self.nodes[n.left].total=left;
        if(right!=oldRight) self.nodes[n.right].total=right;
    }
    function _split(uint256 target,uint256 left,uint256 right) private pure returns(uint256 l,uint256 r) {
        uint256 denominator=left+right;
        if(denominator==0) {
            if(target!=0) revert InvalidTreeState();
            return(0,0);
        }
        l=Math.mulDiv(target,left,denominator);
        r=target-l;
    }
}

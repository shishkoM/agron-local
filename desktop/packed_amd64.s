#include "textflag.h"

// One bit per row. Input has 16 bytes of padding, output is rounded
// to uint32. Each pair plane is exactly rows bytes after its predecessor.
TEXT ·matchBCD(SB), NOSPLIT, $0-40
	MOVQ data+0(FP), AX
	MOVQ rows+8(FP), CX
	MOVQ pattern+16(FP), DX
	MOVQ length+24(FP), SI
	MOVQ out+32(FP), DI
	MOVQ CX, R8
	PXOR X7, X7
	MOVBLZX (DX), R9
	IMULL $0x01010101, R9
	MOVD R9, X1
	PSHUFL $0, X1, X1
	MOVBLZX 8(DX), R9
	IMULL $0x01010101, R9
	MOVD R9, X2
	PSHUFL $0, X2, X2
	MOVBLZX 1(DX), R9
	IMULL $0x01010101, R9
	MOVD R9, X3
	PSHUFL $0, X3, X3
	MOVBLZX 9(DX), R9
	IMULL $0x01010101, R9
	MOVD R9, X4
	PSHUFL $0, X4, X4
next:
	MOVOU (AX), X0
	PAND X2, X0
	PCMPEQB X1, X0
	CMPQ SI, $1
	JE emit
	MOVOU (AX)(CX*1), X5
	PAND X4, X5
	PCMPEQB X3, X5
	PAND X5, X0
	CMPQ SI, $2
	JE emit
	PMOVMSKB X0, R10
	TESTL R10, R10
	JE advance
	MOVQ $2, R11
	LEAQ (AX)(CX*2), R12
more:
	MOVOU (R12), X5
	MOVBLZX 8(DX)(R11*1), R9
	IMULL $0x01010101, R9
	MOVD R9, X6
	PSHUFL $0, X6, X6
	PAND X6, X5
	MOVBLZX (DX)(R11*1), R9
	IMULL $0x01010101, R9
	MOVD R9, X6
	PSHUFL $0, X6, X6
	PCMPEQB X6, X5
	PAND X5, X0
	ADDQ CX, R12
	INCQ R11
	CMPQ R11, SI
	JL more
emit:
	PMOVMSKB X0, R10
	ORW R10, (DI)
advance:
	ADDQ $16, AX
	ADDQ $2, DI
	SUBQ $16, R8
	JG next
	RET
